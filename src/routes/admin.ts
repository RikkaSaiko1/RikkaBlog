import { OpenAPIHono } from "@hono/zod-openapi";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import {
  comments,
  adminActivityLogs,
  animeEntries,
  friendLinks,
  moments,
  navItems,
  pageViews,
  pages,
  posts,
  projects,
  users,
} from "../db/schema";
import {
  CreateAnimeSchema,
  CreateNavItemSchema,
  CreateFriendLinkSchema,
  CreateMomentSchema,
  CreatePageSchema,
  CreatePostSchema,
  CreateProjectSchema,
  ReorderNavItemsSchema,
  UpdateAnimeSchema,
  UpdateCommentStatusSchema,
  UpdateFriendLinkSchema,
  UpdateMomentSchema,
  UpdateNavItemSchema,
  UpdatePageSchema,
  UpdatePostSchema,
  UpdateProjectSchema,
  SiteConfigSchema,
  UpdateUserRoleSchema,
  UpdateUserStatusSchema,
} from "../../common/validators/admin.schema";
import { authMiddleware } from "../middleware/auth";
import { adminMiddleware } from "../middleware/admin";
import type { Bindings } from "../types";
import { createDeletionActivityStatement, pruneDeletionActivityStatement } from "../services/adminActivity";
import { getUsage } from "../services/cloudflare";
import {
  deleteBangumiCollection,
  fetchBangumiSubject,
  mapSubjectToAnime,
  pushAnimeToBangumi,
  searchBangumiSubjects,
  type AnimeStatusValue,
} from "../services/bangumi";
import { syncAnimeFromBangumi } from "../services/animeSync";
import { ensureSiteSettingsTable, getSiteConfig, keepExistingSecrets, SITE_CONFIG_KEY } from "./siteConfig";
import { seedDefaultNavItems } from "./navigation";

type Variables = {
  db: DrizzleD1Database<typeof schema>;
  user?: typeof users.$inferSelect;
};

const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
app.use("/*", authMiddleware, adminMiddleware);

function jsonArray(values: string[]) {
  return JSON.stringify(values);
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

function statColumns() {
  return {
    count: sql<number>`count(*)`,
    // Compare the most recent 7 days with the preceding 7-day window.
    recent: sql<number>`coalesce(sum(case when created_at >= strftime('%s', 'now', '-7 days') then 1 else 0 end), 0)`,
    previous: sql<number>`coalesce(sum(case when created_at >= strftime('%s', 'now', '-14 days') and created_at < strftime('%s', 'now', '-7 days') then 1 else 0 end), 0)`,
  };
}

app.get("/stats", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const [postCount, momentCount, projectCount, pageCount, friendLinkCount, commentCount, userCount, animeCount] = await Promise.all([
    db.select(statColumns()).from(posts).get(),
    db.select(statColumns()).from(moments).get(),
    db.select(statColumns()).from(projects).get(),
    db.select(statColumns()).from(pages).get(),
    db.select(statColumns()).from(friendLinks).get(),
    db.select(statColumns()).from(comments).get(),
    db.select(statColumns()).from(users).get(),
    db.select(statColumns()).from(animeEntries).get(),
  ]);
  return c.json({
    posts: Number(postCount?.count ?? 0),
    moments: Number(momentCount?.count ?? 0),
    projects: Number(projectCount?.count ?? 0),
    pages: Number(pageCount?.count ?? 0),
    friendLinks: Number(friendLinkCount?.count ?? 0),
    comments: Number(commentCount?.count ?? 0),
    users: Number(userCount?.count ?? 0),
    anime: Number(animeCount?.count ?? 0),
    trends: {
      posts: { recent: Number(postCount?.recent ?? 0), previous: Number(postCount?.previous ?? 0) },
      moments: { recent: Number(momentCount?.recent ?? 0), previous: Number(momentCount?.previous ?? 0) },
      projects: { recent: Number(projectCount?.recent ?? 0), previous: Number(projectCount?.previous ?? 0) },
      pages: { recent: Number(pageCount?.recent ?? 0), previous: Number(pageCount?.previous ?? 0) },
      friendLinks: { recent: Number(friendLinkCount?.recent ?? 0), previous: Number(friendLinkCount?.previous ?? 0) },
      comments: { recent: Number(commentCount?.recent ?? 0), previous: Number(commentCount?.previous ?? 0) },
      users: { recent: Number(userCount?.recent ?? 0), previous: Number(userCount?.previous ?? 0) },
      anime: { recent: Number(animeCount?.recent ?? 0), previous: Number(animeCount?.previous ?? 0) },
    },
  });
});

app.get("/analytics", async (c) => {
  const db = c.get("db");
  let rows: Array<{ day: string; count: number }>;
  try {
    rows = await db
      .select({
        day: sql<string>`strftime('%Y-%m-%d', datetime(created_at, 'unixepoch', '+8 hours'))`,
        count: sql<number>`count(*)`,
      })
      .from(pageViews)
      .where(sql`created_at >= strftime('%s', 'now', '-7 days')`)
      .groupBy(sql`1`)
      .orderBy(sql`1`);
  } catch (error) {
    if (error instanceof Error && error.message.includes("no such table")) rows = [];
    else throw error;
  }

  const byDay = new Map(rows.map((row) => [row.day, Number(row.count)]));
  const days: Array<{ date: string; count: number }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(Date.now() - offset * 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000);
    const key = date.toISOString().slice(0, 10);
    days.push({ date: key, count: byDay.get(key) ?? 0 });
  }
  const total = days.reduce((sum, day) => sum + day.count, 0);
  return c.json({ days, total });
});

app.get("/activity", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const [postRows, commentRows, momentRows, friendRows, deletionRows, animeRows] = await Promise.all([
    db
      .select({ title: posts.title, date: posts.publishedAt, createdAt: posts.createdAt })
      .from(posts)
      .where(eq(posts.status, "published"))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(5),
    db
      .select({ content: comments.content, date: comments.createdAt })
      .from(comments)
      .orderBy(desc(comments.createdAt))
      .limit(5),
    db
      .select({ content: moments.contentMd, date: moments.publishedAt, createdAt: moments.createdAt })
      .from(moments)
      .where(eq(moments.status, "published"))
      .orderBy(desc(moments.publishedAt), desc(moments.createdAt))
      .limit(5),
    db
      .select({ name: friendLinks.name, date: friendLinks.createdAt })
      .from(friendLinks)
      .where(eq(friendLinks.status, "draft"))
      .orderBy(desc(friendLinks.createdAt))
      .limit(5),
    db
      .select({ label: adminActivityLogs.label, text: adminActivityLogs.summary, date: adminActivityLogs.createdAt })
      .from(adminActivityLogs)
      .where(sql`created_at >= strftime('%s', 'now', '-30 days')`)
      .orderBy(desc(adminActivityLogs.createdAt))
      .limit(10),
    // 追番动态：最近有变动的条目（同步/推送/手动编辑都会推进 updated_at）
    db
      .select({ title: animeEntries.title, status: animeEntries.status, watched: animeEntries.watched, date: animeEntries.updatedAt })
      .from(animeEntries)
      .orderBy(desc(animeEntries.updatedAt))
      .limit(5),
  ]);

  const items = [
    ...postRows.map((row) => ({ type: "post" as const, text: row.title, date: row.date ?? row.createdAt })),
    ...commentRows.map((row) => ({ type: "comment" as const, text: row.content.slice(0, 40), date: row.date })),
    ...momentRows.map((row) => ({ type: "moment" as const, text: row.content.slice(0, 40), date: row.date ?? row.createdAt })),
    ...friendRows.map((row) => ({ type: "friend" as const, text: `${row.name} 的友链申请等待审核`, date: row.date })),
    ...deletionRows.map((row) => ({ type: "delete" as const, label: row.label, text: row.text, date: row.date })),
    ...animeRows.map((row) => ({
      type: "anime" as const,
      text: row.status === "completed" ? `看完「${row.title}」` : row.watched ? `「${row.title}」看到第 ${row.watched} 集` : `更新「${row.title}」`,
      date: row.date,
    })),
  ]
    .filter((item) => item.date)
    .map((item) => ({ ...item, date: (item.date as Date).toISOString() }))
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 6);

  return c.json({ items });
});

app.get("/usage", async (c) => {
  try {
    return c.json(await getUsage(c.env));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Cloudflare 用量查询失败";
    return c.json({ code: 502, message }, 502);
  }
});

app.get("/site-config", async (c) => {
  const db = c.get("db");
  return c.json(await getSiteConfig(db));
});

app.put("/site-config", async (c) => {
  const db = c.get("db");
  const parsed = SiteConfigSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "站点配置参数不合法" }, 400);

  const config = keepExistingSecrets(parsed.data, await getSiteConfig(db));
  const value = JSON.stringify(config);
  await ensureSiteSettingsTable(db);
  await db
    .insert(schema.siteSettings)
    .values({ key: SITE_CONFIG_KEY, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.siteSettings.key, set: { value, updatedAt: new Date() } });

  return c.json(config);
});

app.get("/nav-items", async (c) => {
  const db = c.get("db");
  await seedDefaultNavItems(db);
  const rows = await db.select().from(navItems).orderBy(navItems.sortOrder, desc(navItems.createdAt));
  return c.json({
    items: rows.map((row) => ({
      id: row.id,
      label: row.label,
      path: row.path,
      sortOrder: row.sortOrder,
      status: row.status,
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
});

app.post("/nav-items", async (c) => {
  const db = c.get("db");
  await seedDefaultNavItems(db);
  const parsed = CreateNavItemSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "导航参数不合法" }, 400);
  const now = new Date();
  const [created] = await db
    .insert(navItems)
    .values({ ...parsed.data, createdAt: now, updatedAt: now })
    .returning();
  return c.json({
    ...created,
    updatedAt: created.updatedAt.toISOString(),
  });
});

app.patch("/nav-items/reorder", async (c) => {
  const db = c.get("db");
  await seedDefaultNavItems(db);
  const parsed = ReorderNavItemsSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "导航排序参数不合法" }, 400);

  const now = new Date();
  await Promise.all(
    parsed.data.ids.map((id, index) =>
      db
        .update(navItems)
        .set({ sortOrder: index * 10, updatedAt: now })
        .where(eq(navItems.id, id)),
    ),
  );

  return c.json({ success: true });
});

app.patch("/nav-items/:id", async (c) => {
  const db = c.get("db");
  await seedDefaultNavItems(db);
  const parsed = UpdateNavItemSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "导航参数不合法" }, 400);
  const [updated] = await db
    .update(navItems)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(navItems.id, c.req.param("id")))
    .returning();
  if (!updated) return c.json({ code: 404, message: "导航不存在" }, 404);
  return c.json({
    ...updated,
    updatedAt: updated.updatedAt.toISOString(),
  });
});

app.delete("/nav-items/:id", async (c) => {
  const db = c.get("db");
  await seedDefaultNavItems(db);
  const id = c.req.param("id");
  const existing = await db.select({ label: navItems.label }).from(navItems).where(eq(navItems.id, id)).get();
  if (existing) {
    await db.batch([
      createDeletionActivityStatement(db, "删除导航", existing.label),
      db.delete(navItems).where(eq(navItems.id, id)),
      pruneDeletionActivityStatement(db),
    ]);
  } else {
    await db.delete(navItems).where(eq(navItems.id, id));
  }
  return c.json({ success: true });
});

app.get("/posts", async (c) => {
  const db = c.get("db");
  const page = Math.max(1, Number(c.req.query("page") || "1"));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || "10")));

  const rows = await db
    .select()
    .from(posts)
    .orderBy(desc(posts.updatedAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const totalRow = await db.select({ count: sql<number>`count(*)` }).from(posts).get();

  return c.json({
    items: rows.map((row) => ({
      ...row,
      tags: parseJsonArray(row.tags),
      publishedAt: iso(row.publishedAt),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    pagination: { page, pageSize, total: Number(totalRow?.count ?? 0) },
  });
});

app.get("/post-taxonomy", async (c) => {
  const rows = await c.get("db").select({ category: posts.category, tags: posts.tags }).from(posts);
  const categories = [...new Set(rows.map((row) => row.category?.trim()).filter((item): item is string => Boolean(item)))].sort(
    (a, b) => a.localeCompare(b, "zh-CN"),
  );
  const tags = [...new Set(rows.flatMap((row) => parseJsonArray(row.tags)).map((tag) => tag.trim()).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b, "zh-CN"),
  );
  return c.json({ categories, tags });
});

app.post("/posts", async (c) => {
  const db = c.get("db");
  const currentUser = c.get("user");
  if (!currentUser) {
    return c.json({ code: 401, message: "用户未认证" }, 401);
  }
  const parsed = CreatePostSchema.safeParse(await c.req.json());

  if (!parsed.success) {
    return c.json({ code: 400, message: "文章参数不合法" }, 400);
  }

  const payload = parsed.data;
  const exists = await db.select({ id: posts.id }).from(posts).where(eq(posts.slug, payload.slug)).get();
  if (exists) {
    return c.json({ code: 400, message: "slug 已存在" }, 400);
  }

  const now = new Date();
  const [created] = await db
    .insert(posts)
    .values({
      authorId: currentUser.id,
      title: payload.title,
      slug: payload.slug,
      summary: payload.summary ?? null,
      cover: payload.cover ?? null,
      tags: jsonArray(payload.tags),
      category: payload.category ?? null,
      contentMd: payload.contentMd,
      status: payload.status,
      publishedAt: payload.status === "published" ? now : null,
      updatedAt: now,
    })
    .returning();

  return c.json(created);
});

app.patch("/posts/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdatePostSchema.safeParse(await c.req.json());

  if (!parsed.success) {
    return c.json({ code: 400, message: "更新参数不合法" }, 400);
  }

  const payload = parsed.data;
  const existing = await db.select().from(posts).where(eq(posts.id, id)).get();
  if (!existing) {
    return c.json({ code: 404, message: "文章不存在" }, 404);
  }

  if (payload.slug && payload.slug !== existing.slug) {
    const slugExists = await db.select({ id: posts.id }).from(posts).where(eq(posts.slug, payload.slug)).get();
    if (slugExists) {
      return c.json({ code: 400, message: "slug 已存在" }, 400);
    }
  }

  const nextStatus = payload.status ?? existing.status;

  const [updated] = await db
    .update(posts)
    .set({
      title: payload.title ?? existing.title,
      slug: payload.slug ?? existing.slug,
      summary: payload.summary !== undefined ? payload.summary : existing.summary,
      cover: payload.cover !== undefined ? payload.cover : existing.cover,
      tags: payload.tags !== undefined ? jsonArray(payload.tags) : existing.tags,
      category: payload.category !== undefined ? payload.category : existing.category,
      contentMd: payload.contentMd ?? existing.contentMd,
      status: nextStatus,
      publishedAt: nextStatus === "published" ? existing.publishedAt ?? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(posts.id, id))
    .returning();

  return c.json(updated);
});

app.delete("/posts/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");

  const existing = await db.select({ id: posts.id, title: posts.title }).from(posts).where(eq(posts.id, id)).get();
  if (!existing) {
    return c.json({ code: 404, message: "文章不存在" }, 404);
  }

  await db.batch([
    createDeletionActivityStatement(db, "删除文章", existing.title),
    db.delete(posts).where(eq(posts.id, id)),
    pruneDeletionActivityStatement(db),
  ]);
  return c.json({ success: true, message: "文章已删除" });
});

app.get("/moments", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(moments).orderBy(desc(moments.updatedAt));
  return c.json({
    items: rows.map((row) => ({
      ...row,
      images: parseJsonArray(row.images),
      publishedAt: iso(row.publishedAt),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
});

app.post("/moments", async (c) => {
  const db = c.get("db");
  const parsed = CreateMomentSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "瞬间参数不合法" }, 400);

  const exists = await db.select({ id: moments.id }).from(moments).where(eq(moments.slug, parsed.data.slug)).get();
  if (exists) return c.json({ code: 400, message: "slug 已存在" }, 400);

  const now = new Date();
  const [created] = await db
    .insert(moments)
    .values({
      slug: parsed.data.slug,
      contentMd: parsed.data.contentMd,
      location: parsed.data.location ?? null,
      images: jsonArray(parsed.data.images),
      frontmatter: "{}",
      status: parsed.data.status,
      publishedAt: parsed.data.status === "published" ? now : null,
      updatedAt: now,
    })
    .returning();
  return c.json(created);
});

app.patch("/moments/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdateMomentSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "瞬间参数不合法" }, 400);

  const existing = await db.select().from(moments).where(eq(moments.id, id)).get();
  if (!existing) return c.json({ code: 404, message: "瞬间不存在" }, 404);
  if (parsed.data.slug && parsed.data.slug !== existing.slug) {
    const exists = await db.select({ id: moments.id }).from(moments).where(eq(moments.slug, parsed.data.slug)).get();
    if (exists) return c.json({ code: 400, message: "slug 已存在" }, 400);
  }

  const nextStatus = parsed.data.status ?? existing.status;
  const [updated] = await db
    .update(moments)
    .set({
      slug: parsed.data.slug ?? existing.slug,
      contentMd: parsed.data.contentMd ?? existing.contentMd,
      location: parsed.data.location !== undefined ? parsed.data.location : existing.location,
      images: parsed.data.images !== undefined ? jsonArray(parsed.data.images) : existing.images,
      status: nextStatus,
      publishedAt: nextStatus === "published" ? existing.publishedAt ?? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(moments.id, id))
    .returning();
  return c.json(updated);
});

app.delete("/moments/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = await db.select({ contentMd: moments.contentMd }).from(moments).where(eq(moments.id, id)).get();
  if (existing) {
    const summary = existing.contentMd.replace(/\s+/g, " ").slice(0, 80);
    await db.batch([
      createDeletionActivityStatement(db, "删除瞬间", summary),
      db.delete(moments).where(eq(moments.id, id)),
      pruneDeletionActivityStatement(db),
    ]);
  } else {
    await db.delete(moments).where(eq(moments.id, id));
  }
  return c.json({ success: true });
});

app.get("/projects", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(projects).orderBy(projects.sortOrder, desc(projects.updatedAt));
  return c.json({
    items: rows.map((row) => ({
      ...row,
      tags: parseJsonArray(row.tags),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
});

app.post("/projects", async (c) => {
  const db = c.get("db");
  const parsed = CreateProjectSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "项目参数不合法" }, 400);
  const [created] = await db
    .insert(projects)
    .values({
      ...parsed.data,
      description: parsed.data.description ?? null,
      icon: parsed.data.icon ?? null,
      githubUrl: parsed.data.githubUrl ?? null,
      tags: jsonArray(parsed.data.tags),
      updatedAt: new Date(),
    })
    .returning();
  return c.json(created);
});

app.patch("/projects/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdateProjectSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "项目参数不合法" }, 400);
  const existing = await db.select().from(projects).where(eq(projects.id, id)).get();
  if (!existing) return c.json({ code: 404, message: "项目不存在" }, 404);
  const [updated] = await db
    .update(projects)
    .set({
      name: parsed.data.name ?? existing.name,
      description: parsed.data.description !== undefined ? parsed.data.description : existing.description,
      icon: parsed.data.icon !== undefined ? parsed.data.icon : existing.icon,
      githubUrl: parsed.data.githubUrl !== undefined ? parsed.data.githubUrl : existing.githubUrl,
      tags: parsed.data.tags !== undefined ? jsonArray(parsed.data.tags) : existing.tags,
      sortOrder: parsed.data.sortOrder ?? existing.sortOrder,
      status: parsed.data.status ?? existing.status,
      updatedAt: new Date(),
    })
    .where(eq(projects.id, id))
    .returning();
  return c.json(updated);
});

app.delete("/projects/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, id)).get();
  if (existing) {
    await db.batch([
      createDeletionActivityStatement(db, "删除项目", existing.name),
      db.delete(projects).where(eq(projects.id, id)),
      pruneDeletionActivityStatement(db),
    ]);
  } else {
    await db.delete(projects).where(eq(projects.id, id));
  }
  return c.json({ success: true });
});

// ===== 追番记录 =====
// ratingX10 在接口层保持整数（十分制 ×10），由前端负责显示成 9.2 这种形式。
// 表结构同样靠运行时创建（见 content.ts 的 ensureAnimeEntriesTable），
// 这里复制一份 SQL 而不是 import：admin 路由与 content 路由互不依赖。
async function ensureAnimeTable(db: DrizzleD1Database<typeof schema>) {
  await db.run(
    "CREATE TABLE IF NOT EXISTS anime_entries (id text PRIMARY KEY NOT NULL, title text NOT NULL, season text, air_date text, status text DEFAULT 'planned' NOT NULL, watched integer, total integer, rating_x10 integer, score_x10 integer, note text, cover text, bangumi_id integer, sort_order integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (strftime('%s', 'now')) NOT NULL, updated_at integer DEFAULT (strftime('%s', 'now')) NOT NULL)",
  );
  await db.run("CREATE INDEX IF NOT EXISTS anime_entries_status_sort_idx ON anime_entries (status, sort_order)");
  // 老库已经有 anime_entries 表（不带 bangumi_id 等列），CREATE TABLE IF NOT EXISTS 不会补列，单独 ALTER。
  // 重复执行会报 duplicate column name，忽略即可。
  for (const statement of [
    "ALTER TABLE anime_entries ADD COLUMN bangumi_id integer",
    "ALTER TABLE anime_entries ADD COLUMN air_date text",
    "ALTER TABLE anime_entries ADD COLUMN score_x10 integer",
    "ALTER TABLE anime_entries ADD COLUMN tags text",
    "ALTER TABLE anime_entries ADD COLUMN summary text",
  ]) {
    try {
      await db.run(statement);
    } catch {
      // 列已存在
    }
  }
}

app.get("/anime", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const rows = await db.select().from(animeEntries).orderBy(animeEntries.sortOrder, desc(animeEntries.updatedAt));
  return c.json({
    items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() })),
  });
});

app.post("/anime", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const parsed = CreateAnimeSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "追番参数不合法" }, 400);
  const [created] = await db
    .insert(animeEntries)
    .values({
      title: parsed.data.title,
      season: parsed.data.season ?? null,
      airDate: parsed.data.airDate ?? null,
      status: parsed.data.status,
      watched: parsed.data.watched ?? null,
      total: parsed.data.total ?? null,
      ratingX10: parsed.data.ratingX10 ?? null,
      scoreX10: parsed.data.scoreX10 ?? null,
      note: parsed.data.note ?? null,
      cover: parsed.data.cover ?? null,
      tags: parsed.data.tags ?? null,
      summary: parsed.data.summary ?? null,
      bangumiId: parsed.data.bangumiId ?? null,
      sortOrder: parsed.data.sortOrder,
      updatedAt: new Date(),
    })
    .returning();
  return c.json(created);
});

app.patch("/anime/:id", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const id = c.req.param("id");
  const parsed = UpdateAnimeSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "追番参数不合法" }, 400);
  const existing = await db.select().from(animeEntries).where(eq(animeEntries.id, id)).get();
  if (!existing) return c.json({ code: 404, message: "追番记录不存在" }, 404);
  const [updated] = await db
    .update(animeEntries)
    .set({
      title: parsed.data.title ?? existing.title,
      season: parsed.data.season !== undefined ? parsed.data.season : existing.season,
      airDate: parsed.data.airDate !== undefined ? parsed.data.airDate : existing.airDate,
      status: parsed.data.status ?? existing.status,
      watched: parsed.data.watched !== undefined ? parsed.data.watched : existing.watched,
      total: parsed.data.total !== undefined ? parsed.data.total : existing.total,
      ratingX10: parsed.data.ratingX10 !== undefined ? parsed.data.ratingX10 : existing.ratingX10,
      scoreX10: parsed.data.scoreX10 !== undefined ? parsed.data.scoreX10 : existing.scoreX10,
      note: parsed.data.note !== undefined ? parsed.data.note : existing.note,
      cover: parsed.data.cover !== undefined ? parsed.data.cover : existing.cover,
      tags: parsed.data.tags !== undefined ? parsed.data.tags : existing.tags,
      summary: parsed.data.summary !== undefined ? parsed.data.summary : existing.summary,
      bangumiId: parsed.data.bangumiId !== undefined ? parsed.data.bangumiId : existing.bangumiId,
      sortOrder: parsed.data.sortOrder ?? existing.sortOrder,
      updatedAt: new Date(),
    })
    .where(eq(animeEntries.id, id))
    .returning();
  return c.json(updated);
});

app.delete("/anime/:id", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const id = c.req.param("id");
  const existing = await db.select().from(animeEntries).where(eq(animeEntries.id, id)).get();
  if (!existing) {
    await db.delete(animeEntries).where(eq(animeEntries.id, id));
    return c.json({ success: true });
  }

  // 已关联 Bangumi 且配置了 token：同时取消 bgm.tv 上的收藏。
  // 推送失败不阻断本地删除——bgm 收藏可手动清理，本地记录丢了才是麻烦。
  let bgmCancelled = false;
  const { token } = await resolveBangumiOptions(c);
  if (existing.bangumiId !== null && token) {
    try {
      await deleteBangumiCollection(existing.bangumiId, token);
      bgmCancelled = true;
    } catch (error) {
      // 404 = bgm 上本来就没有这条收藏，视为成功；其他错误保留本地删除
      const message = error instanceof Error ? error.message : String(error);
      if (/404|没有找到/i.test(message)) bgmCancelled = true;
    }
  }

  await db.batch([
    createDeletionActivityStatement(db, "删除追番", existing.title),
    db.delete(animeEntries).where(eq(animeEntries.id, id)),
    pruneDeletionActivityStatement(db),
  ]);
  return c.json({ success: true, bgmCancelled });
});

// ===== Bangumi 同步 =====
// token 优先用后台配置，其次回落到 Worker Secret，方便不想把 token 写进数据库的人。
async function resolveBangumiOptions(c: { env: Bindings; get: (key: "db") => DrizzleD1Database<typeof schema> }) {
  const config = await getSiteConfig(c.get("db"));
  const username = (config.bangumiConfig?.username ?? "").trim();
  const token = (config.bangumiConfig?.token ?? "").trim() || (c.env.BANGUMI_TOKEN ?? "").trim();
  return { username, token: token || null };
}

// 代理搜索：前端不能直连 api.bgm.tv（CORS + 必须带 UA）
app.get("/anime/bangumi/search", async (c) => {
  const keyword = (c.req.query("q") ?? "").trim();
  if (!keyword) return c.json({ items: [] });
  try {
    const items = await searchBangumiSubjects(keyword, 10);
    return c.json({
      items: items.map((item) => ({
        id: item.id,
        name: item.name,
        nameCn: item.name_cn ?? "",
        airDate: item.date ?? "",
        eps: typeof item.eps === "number" && item.eps > 0 ? item.eps : null,
        platform: item.platform ?? "",
        score: typeof item.rating?.score === "number" ? item.rating.score : null,
        cover: item.images?.common ?? item.images?.medium ?? item.images?.small ?? null,
        summary: item.summary ?? "",
        tags: Array.isArray(item.tags) ? item.tags.map((tag) => tag.name).slice(0, 6) : [],
      })),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bangumi 搜索失败";
    return c.json({ code: 502, message }, 502);
  }
});

// 推送单条追番到 Bangumi（博客 → bgm.tv）。
// 只推送状态、评分、感想和已看集数；标题/封面等元信息以 Bangumi 为准，不回写。
app.post("/anime/:id/push", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const id = c.req.param("id");

  const row = await db.select().from(animeEntries).where(eq(animeEntries.id, id)).get();
  if (!row) return c.json({ code: 404, message: "追番记录不存在" }, 404);
  if (typeof row.bangumiId !== "number" || row.bangumiId <= 0) {
    return c.json({ code: 400, message: "该番剧没有关联 Bangumi 条目，无法推送" }, 400);
  }

  const { token } = await resolveBangumiOptions(c);
  if (!token) {
    return c.json({ code: 400, message: "请先在站点配置里填写 Bangumi Access Token" }, 400);
  }

  try {
    const result = await pushAnimeToBangumi(
      {
        bangumiId: row.bangumiId,
        status: row.status as AnimeStatusValue,
        ratingX10: row.ratingX10,
        note: row.note,
        watched: row.watched,
      },
      token,
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "推送到 Bangumi 失败";
    return c.json({ code: 502, message }, 502);
  }
});

// 全量同步：按 bangumiId 对齐，已存在就更新进度，不存在就新建。
// 只同步 bangumi 来的记录，手动录入的（bangumiId 为空）不会被删也不会被覆盖。
// 注意：这条必须注册在 /anime/bangumi/:subjectId 之前，否则 "sync" 会被当成 subjectId。
app.post("/anime/bangumi/sync", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);

  const { username, token } = await resolveBangumiOptions(c);
  if (!username) {
    return c.json({ code: 400, message: "请先在站点配置里填写 Bangumi 用户名" }, 400);
  }

  try {
    return c.json(await syncAnimeFromBangumi(db, { username, token }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bangumi 同步失败";
    return c.json({ code: 502, message }, 502);
  }
});

// 批量上传：把本地全部关联了 Bangumi 的追番推到 bgm.tv。
// 串行执行——Bangumi 写接口有限流，并发容易撞 429；单条失败不中断，
// 最后把失败明细一起返回，前端可以提示用户重试哪几条。
// 同样必须注册在 /anime/bangumi/:subjectId 之前，否则 "push-all" 会被当成 subjectId。
app.post("/anime/bangumi/push-all", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);

  const { token } = await resolveBangumiOptions(c);
  if (!token) {
    return c.json({ code: 400, message: "请先在站点配置里填写 Bangumi Access Token" }, 400);
  }

  const rows = await db.select().from(animeEntries);
  const targets = rows.filter((row) => typeof row.bangumiId === "number" && row.bangumiId > 0);

  let pushed = 0;
  let failed = 0;
  const errors: Array<{ title: string; bangumiId: number; message: string }> = [];

  for (const row of targets) {
    const bangumiId = row.bangumiId as number;
    try {
      await pushAnimeToBangumi(
        {
          bangumiId,
          status: row.status as AnimeStatusValue,
          ratingX10: row.ratingX10,
          note: row.note,
          watched: row.watched,
        },
        token,
      );
      pushed += 1;
    } catch (error) {
      failed += 1;
      errors.push({
        title: row.title,
        bangumiId,
        message: error instanceof Error ? error.message : "推送失败",
      });
    }
  }

  return c.json({
    pushed,
    skipped: rows.length - targets.length,
    failed,
    total: targets.length,
    errors,
  });
});

// 按 Bangumi ID 导入单条（或给已有记录补元信息）
app.post("/anime/bangumi/:subjectId", async (c) => {
  const db = c.get("db");
  await ensureAnimeTable(db);
  const subjectId = Number(c.req.param("subjectId"));
  if (!Number.isInteger(subjectId) || subjectId <= 0) {
    return c.json({ code: 400, message: "Bangumi ID 不合法" }, 400);
  }

  const { token } = await resolveBangumiOptions(c);
  let draft;
  try {
    draft = mapSubjectToAnime(await fetchBangumiSubject(subjectId, { token }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bangumi 条目获取失败";
    return c.json({ code: 502, message }, 502);
  }
  if (!draft) return c.json({ code: 404, message: "Bangumi 条目信息不完整" }, 404);

  const existing = await db.select().from(animeEntries).where(eq(animeEntries.bangumiId, draft.bangumiId)).get();
  if (existing) {
    const [updated] = await db
      .update(animeEntries)
      .set({
        title: draft.title,
        season: draft.season ?? existing.season,
        airDate: draft.airDate ?? existing.airDate,
        total: draft.total ?? existing.total,
        scoreX10: draft.scoreX10 ?? existing.scoreX10,
        cover: draft.cover ?? existing.cover,
        summary: draft.summary ?? existing.summary,
        tags: draft.tags ?? existing.tags,
        updatedAt: new Date(),
      })
      .where(eq(animeEntries.id, existing.id))
      .returning();
    return c.json({ item: updated, created: false });
  }

  const [created] = await db
    .insert(animeEntries)
    .values({
      title: draft.title,
      season: draft.season,
      airDate: draft.airDate,
      status: draft.status,
      watched: draft.watched,
      total: draft.total,
      ratingX10: draft.ratingX10,
      scoreX10: draft.scoreX10,
      note: draft.note,
      cover: draft.cover,
      summary: draft.summary,
      tags: draft.tags,
      bangumiId: draft.bangumiId,
      updatedAt: new Date(),
    })
    .returning();
  return c.json({ item: created, created: true });
});

app.get("/pages", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(pages).orderBy(desc(pages.updatedAt));
  return c.json({ items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() })) });
});

app.post("/pages", async (c) => {
  const db = c.get("db");
  const parsed = CreatePageSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "页面参数不合法" }, 400);
  const exists = await db.select({ id: pages.id }).from(pages).where(eq(pages.slug, parsed.data.slug)).get();
  if (exists) return c.json({ code: 400, message: "slug 已存在" }, 400);
  const [created] = await db
    .insert(pages)
    .values({ ...parsed.data, frontmatter: "{}", updatedAt: new Date() })
    .returning();
  return c.json(created);
});

app.patch("/pages/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdatePageSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "页面参数不合法" }, 400);
  const existing = await db.select().from(pages).where(eq(pages.id, id)).get();
  if (!existing) return c.json({ code: 404, message: "页面不存在" }, 404);
  if (parsed.data.slug && parsed.data.slug !== existing.slug) {
    const exists = await db.select({ id: pages.id }).from(pages).where(eq(pages.slug, parsed.data.slug)).get();
    if (exists) return c.json({ code: 400, message: "slug 已存在" }, 400);
  }
  const [updated] = await db
    .update(pages)
    .set({
      slug: parsed.data.slug ?? existing.slug,
      title: parsed.data.title ?? existing.title,
      contentMd: parsed.data.contentMd ?? existing.contentMd,
      status: parsed.data.status ?? existing.status,
      updatedAt: new Date(),
    })
    .where(eq(pages.id, id))
    .returning();
  return c.json(updated);
});

app.delete("/pages/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, id)).get();
  if (existing) {
    await db.batch([
      createDeletionActivityStatement(db, "删除页面", existing.title),
      db.delete(pages).where(eq(pages.id, id)),
      pruneDeletionActivityStatement(db),
    ]);
  } else {
    await db.delete(pages).where(eq(pages.id, id));
  }
  return c.json({ success: true });
});

app.get("/friend-links", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(friendLinks).orderBy(friendLinks.sortOrder, desc(friendLinks.updatedAt));
  return c.json({ items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() })) });
});

app.post("/friend-links", async (c) => {
  const db = c.get("db");
  const parsed = CreateFriendLinkSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "友链参数不合法" }, 400);
  const [created] = await db
    .insert(friendLinks)
    .values({
      ...parsed.data,
      description: parsed.data.description ?? null,
      avatarUrl: parsed.data.avatarUrl ?? null,
      updatedAt: new Date(),
    })
    .returning();
  return c.json(created);
});

app.patch("/friend-links/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdateFriendLinkSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "友链参数不合法" }, 400);
  const existing = await db.select().from(friendLinks).where(eq(friendLinks.id, id)).get();
  if (!existing) return c.json({ code: 404, message: "友链不存在" }, 404);
  const [updated] = await db
    .update(friendLinks)
    .set({
      name: parsed.data.name ?? existing.name,
      description: parsed.data.description !== undefined ? parsed.data.description : existing.description,
      url: parsed.data.url ?? existing.url,
      avatarUrl: parsed.data.avatarUrl !== undefined ? parsed.data.avatarUrl : existing.avatarUrl,
      sortOrder: parsed.data.sortOrder ?? existing.sortOrder,
      status: parsed.data.status ?? existing.status,
      updatedAt: new Date(),
    })
    .where(eq(friendLinks.id, id))
    .returning();
  return c.json(updated);
});

app.delete("/friend-links/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = await db.select({ name: friendLinks.name }).from(friendLinks).where(eq(friendLinks.id, id)).get();
  if (existing) {
    await db.batch([
      createDeletionActivityStatement(db, "删除友链", existing.name),
      db.delete(friendLinks).where(eq(friendLinks.id, id)),
      pruneDeletionActivityStatement(db),
    ]);
  } else {
    await db.delete(friendLinks).where(eq(friendLinks.id, id));
  }
  return c.json({ success: true });
});

app.get("/comments", async (c) => {
  const db = c.get("db");
  const page = Math.max(1, Number(c.req.query("page") || "1"));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || "10")));
  // 分类筛选：不传 / 传非法值都当作「全部」
  const targetTypeQuery = c.req.query("targetType");
  const targetType = targetTypeQuery === "post" || targetTypeQuery === "anime" ? targetTypeQuery : undefined;
  const targetFilter = targetType ? eq(comments.targetType, targetType) : undefined;

  // 番剧锐评的 post_id 是 NULL，所以 posts 必须用 left join，否则整类评论会被过滤掉
  const rows = await db
    .select({
      id: comments.id,
      postId: comments.postId,
      userId: comments.userId,
      targetType: comments.targetType,
      targetSlug: comments.targetSlug,
      content: comments.content,
      status: comments.status,
      createdAt: comments.createdAt,
      updatedAt: comments.updatedAt,
      username: users.username,
      postTitle: posts.title,
    })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .leftJoin(posts, eq(comments.postId, posts.id))
    .where(targetFilter)
    .orderBy(desc(comments.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  // 番剧标题单独查：target_slug 存的是 bangumiId，同步后条目 id 会变，标题得现查
  const animeSlugs = rows
    .filter((row) => row.targetType === "anime" && row.targetSlug)
    .map((row) => String(row.targetSlug));
  const animeTitles = new Map<string, string>();

  if (animeSlugs.length > 0) {
    const numericIds = animeSlugs
      .map((slug) => Number(slug))
      .filter((value) => Number.isInteger(value));
    const conditions = [
      numericIds.length > 0 ? inArray(animeEntries.bangumiId, numericIds) : undefined,
      inArray(animeEntries.id, animeSlugs),
    ].filter((condition) => condition !== undefined);
    const entries = await db
      .select({ id: animeEntries.id, bangumiId: animeEntries.bangumiId, title: animeEntries.title })
      .from(animeEntries)
      .where(or(...conditions));

    for (const entry of entries) {
      if (entry.bangumiId !== null) animeTitles.set(String(entry.bangumiId), entry.title);
      animeTitles.set(entry.id, entry.title);
    }
  }

  const items = rows.map((row) => ({
    ...row,
    postTitle: row.postTitle ?? null,
    animeTitle: row.targetType === "anime" && row.targetSlug ? (animeTitles.get(String(row.targetSlug)) ?? null) : null,
  }));

  const totalRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(comments)
    .where(targetFilter)
    .get();

  return c.json({ items, pagination: { page, pageSize, total: Number(totalRow?.count ?? 0) } });
});

app.patch("/comments/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = UpdateCommentStatusSchema.safeParse(await c.req.json());

  if (!parsed.success) {
    return c.json({ code: 400, message: "评论状态不合法" }, 400);
  }

  const [updated] = await db
    .update(comments)
    .set({ status: parsed.data.status, updatedAt: new Date() })
    .where(eq(comments.id, id))
    .returning();

  if (!updated) {
    return c.json({ code: 404, message: "评论不存在" }, 404);
  }

  return c.json(updated);
});

app.get("/users", async (c) => {
  const db = c.get("db");
  const page = Math.max(1, Number(c.req.query("page") || "1"));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || "10")));

  const rows = await db
    .select({
      id: users.id,
      githubId: users.githubId,
      username: users.username,
      email: users.email,
      avatarUrl: users.avatarUrl,
      role: users.role,
      status: users.status,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const totalRow = await db.select({ count: sql<number>`count(*)` }).from(users).get();

  return c.json({ items: rows, pagination: { page, pageSize, total: Number(totalRow?.count ?? 0) } });
});

app.patch("/users/:id/role", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const currentUser = c.get("user");
  const parsed = UpdateUserRoleSchema.safeParse(await c.req.json());

  if (!parsed.success) {
    return c.json({ code: 400, message: "角色参数不合法" }, 400);
  }

  if (currentUser?.id === id && parsed.data.role !== "admin") {
    return c.json({ code: 400, message: "不能移除自己的管理员权限" }, 400);
  }

  const [updated] = await db
    .update(users)
    .set({ role: parsed.data.role, updatedAt: new Date() })
    .where(eq(users.id, id))
    .returning();

  if (!updated) {
    return c.json({ code: 404, message: "用户不存在" }, 404);
  }

  return c.json(updated);
});

app.patch("/users/:id/status", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const currentUser = c.get("user");
  const parsed = UpdateUserStatusSchema.safeParse(await c.req.json());

  if (!parsed.success) {
    return c.json({ code: 400, message: "状态参数不合法" }, 400);
  }

  if (currentUser?.id === id && parsed.data.status !== "active") {
    return c.json({ code: 400, message: "不能禁用自己的账户" }, 400);
  }

  const [updated] = await db
    .update(users)
    .set({ status: parsed.data.status, updatedAt: new Date() })
    .where(eq(users.id, id))
    .returning();

  if (!updated) {
    return c.json({ code: 404, message: "用户不存在" }, 404);
  }

  return c.json(updated);
});

export default app;
