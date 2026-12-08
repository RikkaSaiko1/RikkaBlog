import { OpenAPIHono } from "@hono/zod-openapi";
import { and, desc, eq, sql } from "drizzle-orm";
import { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import {
  comments,
  adminActivityLogs,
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
  CreateNavItemSchema,
  CreateFriendLinkSchema,
  CreateMomentSchema,
  CreatePageSchema,
  CreatePostSchema,
  CreateProjectSchema,
  ReorderNavItemsSchema,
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
import { ensureSiteSettingsTable, getSiteConfig, SITE_CONFIG_KEY } from "./siteConfig";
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
  const [postCount, momentCount, projectCount, pageCount, friendLinkCount, commentCount, userCount] = await Promise.all([
    db.select(statColumns()).from(posts).get(),
    db.select(statColumns()).from(moments).get(),
    db.select(statColumns()).from(projects).get(),
    db.select(statColumns()).from(pages).get(),
    db.select(statColumns()).from(friendLinks).get(),
    db.select(statColumns()).from(comments).get(),
    db.select(statColumns()).from(users).get(),
  ]);
  return c.json({
    posts: Number(postCount?.count ?? 0),
    moments: Number(momentCount?.count ?? 0),
    projects: Number(projectCount?.count ?? 0),
    pages: Number(pageCount?.count ?? 0),
    friendLinks: Number(friendLinkCount?.count ?? 0),
    comments: Number(commentCount?.count ?? 0),
    users: Number(userCount?.count ?? 0),
    trends: {
      posts: { recent: Number(postCount?.recent ?? 0), previous: Number(postCount?.previous ?? 0) },
      moments: { recent: Number(momentCount?.recent ?? 0), previous: Number(momentCount?.previous ?? 0) },
      projects: { recent: Number(projectCount?.recent ?? 0), previous: Number(projectCount?.previous ?? 0) },
      pages: { recent: Number(pageCount?.recent ?? 0), previous: Number(pageCount?.previous ?? 0) },
      friendLinks: { recent: Number(friendLinkCount?.recent ?? 0), previous: Number(friendLinkCount?.previous ?? 0) },
      comments: { recent: Number(commentCount?.recent ?? 0), previous: Number(commentCount?.previous ?? 0) },
      users: { recent: Number(userCount?.recent ?? 0), previous: Number(userCount?.previous ?? 0) },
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
  const [postRows, commentRows, momentRows, friendRows, deletionRows] = await Promise.all([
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
  ]);

  const items = [
    ...postRows.map((row) => ({ type: "post" as const, text: row.title, date: row.date ?? row.createdAt })),
    ...commentRows.map((row) => ({ type: "comment" as const, text: row.content.slice(0, 40), date: row.date })),
    ...momentRows.map((row) => ({ type: "moment" as const, text: row.content.slice(0, 40), date: row.date ?? row.createdAt })),
    ...friendRows.map((row) => ({ type: "friend" as const, text: `${row.name} 的友链申请等待审核`, date: row.date })),
    ...deletionRows.map((row) => ({ type: "delete" as const, label: row.label, text: row.text, date: row.date })),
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

  const value = JSON.stringify(parsed.data);
  await ensureSiteSettingsTable(db);
  await db
    .insert(schema.siteSettings)
    .values({ key: SITE_CONFIG_KEY, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.siteSettings.key, set: { value, updatedAt: new Date() } });

  return c.json(parsed.data);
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

  const rows = await db
    .select({
      id: comments.id,
      postId: comments.postId,
      userId: comments.userId,
      content: comments.content,
      status: comments.status,
      createdAt: comments.createdAt,
      updatedAt: comments.updatedAt,
      username: users.username,
      postTitle: posts.title,
    })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .innerJoin(posts, eq(comments.postId, posts.id))
    .orderBy(desc(comments.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const totalRow = await db.select({ count: sql<number>`count(*)` }).from(comments).get();

  return c.json({ items: rows, pagination: { page, pageSize, total: Number(totalRow?.count ?? 0) } });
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
