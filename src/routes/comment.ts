import { OpenAPIHono } from "@hono/zod-openapi";
import { and, desc, eq, or } from "drizzle-orm";
import { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { animeEntries, comments, posts, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { moderateCommentWithConfig } from "../services/ai";
import { createDeletionActivityStatement, pruneDeletionActivityStatement } from "../services/adminActivity";
import type { Bindings } from "../types";
import { getSiteConfig } from "./siteConfig";
import { z } from "@hono/zod-openapi";

type Variables = {
  db: DrizzleD1Database<typeof schema>;
  user?: typeof users.$inferSelect;
};

const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
const protectedRoutes = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

// 与 content.ts / admin.ts 的 ensure*Table 同理：线上实际靠运行时建表（d1_migrations 只记了 0000），
// 光写迁移文件不生效，所以评论表也在这里兜底建 + 补列。
// 整个流程含写操作（回填 target_slug），用模块级 promise 缓存保证每个 isolate 只跑一次。
let commentsSchemaReady: Promise<void> | null = null;

function ensureCommentsTable(db: DrizzleD1Database<typeof schema>) {
  if (!commentsSchemaReady) {
    commentsSchemaReady = (async () => {
      await db.run(
        "CREATE TABLE IF NOT EXISTS comments (id text PRIMARY KEY NOT NULL, post_id text REFERENCES posts(id) ON DELETE CASCADE, target_type text DEFAULT 'post' NOT NULL, target_slug text, parent_id text, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, content text NOT NULL, status text DEFAULT 'visible' NOT NULL, created_at integer DEFAULT (strftime('%s', 'now')) NOT NULL, updated_at integer DEFAULT (strftime('%s', 'now')) NOT NULL)",
      );
      await db.run("CREATE INDEX IF NOT EXISTS comments_target_created_at_idx ON comments (target_type, target_slug, created_at)");
      for (const statement of [
        "ALTER TABLE comments ADD COLUMN target_type text DEFAULT 'post' NOT NULL",
        "ALTER TABLE comments ADD COLUMN target_slug text",
        "ALTER TABLE comments ADD COLUMN parent_id text",
      ]) {
        try {
          await db.run(statement);
        } catch {
          // 列已存在
        }
      }
      // 老数据（0004 迁移前）没有 target_slug，回填成所属文章的 slug，
      // 否则按 targetSlug 查文章评论会查不到历史评论。
      try {
        await db.run(
          "UPDATE comments SET target_slug = (SELECT slug FROM posts WHERE posts.id = comments.post_id) WHERE target_slug IS NULL AND post_id IS NOT NULL",
        );
      } catch {
        // 忽略
      }
    })().catch((error) => {
      // 建表失败不能让评论接口整体挂掉，下次请求重试
      commentsSchemaReady = null;
      throw error;
    });
  }
  return commentsSchemaReady;
}

const CreateTargetCommentSchema = z.object({
  targetType: z.enum(["post", "anime"]),
  targetSlug: z.string().trim().min(1).max(120),
  parentId: z.string().trim().min(1).max(128).optional(),
  content: z.string().trim().min(1).max(1000),
});

// 目标存在性校验按类型分派：文章查 posts（要求已发布），
// 追番查 anime_entries（target_slug 存 bangumiId，没有 bangumiId 的条目退回用条目 id）。
// 返回的 slug 是归一化后的落库值——传条目 id 进来也会统一成 bangumiId，
// 这样同步时条目 id 变了评论也不会失联。
async function targetExists(db: DrizzleD1Database<typeof schema>, targetType: "post" | "anime", targetSlug: string) {
  if (targetType === "anime") {
    const row = await db
      .select({ id: animeEntries.id, bangumiId: animeEntries.bangumiId })
      .from(animeEntries)
      .where(or(eq(animeEntries.bangumiId, Number(targetSlug)), eq(animeEntries.id, targetSlug)))
      .get();
    if (!row) return null;
    return { id: row.id, slug: row.bangumiId === null ? row.id : String(row.bangumiId) };
  }
  const post = await db
    .select({ id: posts.id, slug: posts.slug })
    .from(posts)
    .where(and(eq(posts.slug, targetSlug), eq(posts.status, "published")))
    .get();
  return post ?? null;
}

app.get("/", async (c) => {
  const db = c.get("db");
  await ensureCommentsTable(db);
  const targetType = c.req.query("targetType");
  const targetSlug = c.req.query("targetSlug");
  if (targetType !== "post" && targetType !== "anime") {
    return c.json({ code: 400, message: "targetType 不合法" }, 400);
  }
  if (!targetSlug) {
    return c.json({ code: 400, message: "targetSlug 不能为空" }, 400);
  }

  // 归一化：追番传入条目 id 时也能查到按 bangumiId 落库的评论
  let slug = targetSlug;
  if (targetType === "anime") {
    const target = await targetExists(db, "anime", targetSlug);
    if (target) slug = target.slug;
  }

  const rows = await db
    .select({
      id: comments.id,
      postId: comments.postId,
      targetType: comments.targetType,
      targetSlug: comments.targetSlug,
      parentId: comments.parentId,
      userId: comments.userId,
      content: comments.content,
      status: comments.status,
      createdAt: comments.createdAt,
      updatedAt: comments.updatedAt,
      username: users.username,
      avatarUrl: users.avatarUrl,
    })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .where(and(eq(comments.targetType, targetType), eq(comments.targetSlug, slug), eq(comments.status, "visible")))
    .orderBy(desc(comments.createdAt));

  return c.json(
    rows.map((row) => ({
      id: row.id,
      postId: row.postId,
      targetType: row.targetType,
      targetSlug: row.targetSlug,
      parentId: row.parentId,
      userId: row.userId,
      content: row.content,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      user: {
        id: row.userId,
        username: row.username,
        avatarUrl: row.avatarUrl,
      },
    })),
  );
});

protectedRoutes.use("/*", authMiddleware);

protectedRoutes.post("/", async (c) => {
  const db = c.get("db");
  const currentUser = c.get("user");
  if (!currentUser) return c.json({ code: 401, message: "用户未认证" }, 401);
  await ensureCommentsTable(db);

  const json = await c.req.json().catch(() => null);
  const parsed = CreateTargetCommentSchema.safeParse(json);
  if (!parsed.success) {
    return c.json({ code: 400, message: "评论内容不合法" }, 400);
  }
  const { targetType, targetSlug, parentId, content } = parsed.data;

  const target = await targetExists(db, targetType, targetSlug);
  if (!target) {
    return c.json({ code: 404, message: "评论目标不存在" }, 404);
  }

  const config = await getSiteConfig(db);
  const moderation = await moderateCommentWithConfig(config.aiConfig, content);
  const [created] = await db
    .insert(comments)
    .values({
      // post_id 外键指向 posts，追番锐评必须留空
      postId: targetType === "post" ? target.id : null,
      targetType,
      targetSlug: target.slug,
      parentId,
      userId: currentUser.id,
      content,
      status: moderation.flagged ? "hidden" : "visible",
      updatedAt: new Date(),
    })
    .returning();

  return c.json({
    id: created.id,
    postId: created.postId,
    targetType: created.targetType,
    targetSlug: created.targetSlug,
    parentId: created.parentId,
    userId: created.userId,
    content: created.content,
    status: created.status,
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
    user: {
      id: currentUser.id,
      username: currentUser.username,
      avatarUrl: currentUser.avatarUrl,
    },
  });
});

protectedRoutes.delete("/:id", async (c) => {
  const db = c.get("db");
  const currentUser = c.get("user");
  if (!currentUser) {
    return c.json({ code: 401, message: "用户未认证" }, 401);
  }
  const id = c.req.param("id");
  await ensureCommentsTable(db);

  const comment = await db.select().from(comments).where(eq(comments.id, id)).get();

  if (!comment) {
    return c.json({ code: 404, message: "评论不存在" }, 404);
  }

  if (comment.userId !== currentUser.id && currentUser.role !== "admin") {
    return c.json({ code: 403, message: "无权限删除该评论" }, 403);
  }

  const targetLabel = comment.targetSlug
    ? comment.targetType === "anime"
      ? `番剧 ${comment.targetSlug}`
      : `文章 ${comment.targetSlug}`
    : "一条评论";

  await db.batch([
    createDeletionActivityStatement(db, "删除评论", targetLabel),
    db.delete(comments).where(eq(comments.id, id)),
    pruneDeletionActivityStatement(db),
  ]);

  return c.json({ success: true, message: "评论已删除" });
});

export default new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>()
  .route("/", app)
  .route("/", protectedRoutes);
