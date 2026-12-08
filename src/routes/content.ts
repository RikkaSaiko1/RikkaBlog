import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { animeEntries, friendLinks, moments, pageViews, pages, posts, projects } from "../db/schema";
import type { Bindings } from "../types";
import { ApplyFriendLinkSchema } from "../../common/validators/admin.schema";
import { syncAnimeFromBangumi } from "../services/animeSync";
import { fetchBangumiSubjectComments } from "../services/bangumi";
import { ensureSiteSettingsTable, getSiteConfig } from "./siteConfig";

type Variables = {
  db: DrizzleD1Database<typeof schema>;
};

const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

function safeJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function momentDto(row: typeof moments.$inferSelect) {
  return {
    id: row.id,
    slug: row.slug,
    contentMd: row.contentMd,
    location: row.location,
    images: safeJson<string[]>(row.images, []),
    frontmatter: safeJson<Record<string, unknown>>(row.frontmatter, {}),
    status: row.status,
    publishedAt: iso(row.publishedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

app.get("/moments", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select()
    .from(moments)
    .where(eq(moments.status, "published"))
    .orderBy(desc(moments.publishedAt), desc(moments.createdAt));
  return c.json(rows.map(momentDto));
});

app.get("/pages/:slug", async (c) => {
  const db = c.get("db");
  const slug = c.req.param("slug");
  const row = await db
    .select()
    .from(pages)
    .where(and(eq(pages.slug, slug), eq(pages.status, "published")))
    .get();
  if (!row) return c.json({ code: 404, message: "页面不存在" }, 404);
  return c.json({
    id: row.id,
    slug: row.slug,
    title: row.title,
    contentMd: row.contentMd,
    frontmatter: safeJson<Record<string, unknown>>(row.frontmatter, {}),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
});

app.get("/projects", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select()
    .from(projects)
    .where(eq(projects.status, "published"))
    .orderBy(projects.sortOrder, desc(projects.createdAt));
  return c.json(
    rows.map((row) => ({
      ...row,
      tags: safeJson<string[]>(row.tags, []),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  );
});

// 追番表与 nav_items / page_views 一样走「首次访问时建表」：
// 线上实际是靠这些 ensure*Table 建表的（d1_migrations 只记了 0000），
// 所以新表必须自建，光写迁移文件不会生效。
async function ensureAnimeEntriesTable(db: DrizzleD1Database<typeof schema>) {
  await db.run(
    "CREATE TABLE IF NOT EXISTS anime_entries (id text PRIMARY KEY NOT NULL, title text NOT NULL, season text, air_date text, status text DEFAULT 'planned' NOT NULL, watched integer, total integer, rating_x10 integer, score_x10 integer, note text, cover text, bangumi_id integer, sort_order integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (strftime('%s', 'now')) NOT NULL, updated_at integer DEFAULT (strftime('%s', 'now')) NOT NULL)",
  );
  await db.run("CREATE INDEX IF NOT EXISTS anime_entries_status_sort_idx ON anime_entries (status, sort_order)");
  // 与 admin.ts 同理：老表补新列，重复执行报 duplicate column name 时忽略。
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

// 追番：前台 /anime 直接读这张表，后台增删改后立即生效。
// 不按 status 过滤——「想看 / 搁置」也要能在前台筛选里看到。
//
// 数据陈旧时先用现有数据立即响应，再在后台从 Bangumi 拉一次并回写，
// 这样用户改完 bgm 收藏刷新页面就能看到，又不用为每次访问付 1.7s+ 的同步延迟。
const ANIME_STALE_MS = 2 * 60 * 1000;
// Worker 实例级的节流：同一实例内两次后台同步至少间隔这么久，避免刷新风暴打到 bgm 限流
const ANIME_SYNC_THROTTLE_MS = 60 * 1000;
let lastAnimeSyncAt = 0;

function runInBackground(c: Context<{ Bindings: Bindings; Variables: Variables }>, task: () => Promise<unknown>) {
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(task());
      return;
    }
  } catch {
    // 没有 ExecutionContext（如单测直接调用）时退化成 fire-and-forget
  }
  void task();
}

function isAnimeStale(rows: { updatedAt: Date }[]) {
  if (rows.length === 0) return true;
  const newest = rows.reduce((max, row) => (row.updatedAt.getTime() > max ? row.updatedAt.getTime() : max), 0);
  return Date.now() - newest > ANIME_STALE_MS;
}

function scheduleAnimeSync(c: Context<{ Bindings: Bindings; Variables: Variables }>) {
  const now = Date.now();
  if (now - lastAnimeSyncAt < ANIME_SYNC_THROTTLE_MS) return;
  lastAnimeSyncAt = now;
  runInBackground(c, async () => {
    try {
      const db = c.get("db");
      await ensureSiteSettingsTable(db);
      const config = await getSiteConfig(db);
      const username = (config.bangumiConfig?.username ?? "").trim();
      if (!username) return;
      const token = (config.bangumiConfig?.token ?? "").trim() || (c.env.BANGUMI_TOKEN ?? "").trim() || null;
      await syncAnimeFromBangumi(db, { username, token });
    } catch (error) {
      // 后台刷新失败不影响前台响应，下次访问会再试
      console.warn("anime background sync failed:", error instanceof Error ? error.message : error);
    }
  });
}

app.get("/anime", async (c) => {
  const db = c.get("db");
  await ensureAnimeEntriesTable(db);
  const rows = await db.select().from(animeEntries).orderBy(animeEntries.sortOrder, desc(animeEntries.createdAt));
  if (isAnimeStale(rows)) scheduleAnimeSync(c);
  return c.json(
    rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  );
});

// 条目吐槽（短评）：实时从 Bangumi 拉，不落库——吐槽变化快，缓存进数据库
// 反而会让同步变慢、内容变旧。按条目做一层进程内短缓存，避免反复开关弹窗时重复请求。
const ANIME_COMMENT_CACHE_TTL_MS = 5 * 60 * 1000;
// Bangumi 一页最多 20 条，且最新一页里混着不少水贴，一页常常凑不够数，
// 所以单次请求最多连翻这么多页（=最多 80 条原始数据），防止极端情况下打爆接口。
const ANIME_COMMENT_MAX_PAGES = 4;
const ANIME_COMMENT_PAGE_SIZE = 20;
// 短评少于这个字数基本是「草」「+1」「好看」这类灌水，直接滤掉
const ANIME_COMMENT_MIN_LENGTH = 4;
type AnimeCommentDto = {
  id: number;
  nickname: string;
  avatar: string | null;
  rate: number | null;
  comment: string;
  updatedAt: string | null;
};
type AnimeCommentPayload = {
  total: number;
  comments: AnimeCommentDto[];
  // 还有没有更早的吐槽；配合 nextOffset 做滚动续拉
  hasMore: boolean;
  // 下一页的起点（Bangumi 原始列表的 offset，不是过滤后的条数）
  nextOffset: number;
};
const animeCommentCache = new Map<string, { at: number; payload: AnimeCommentPayload }>();

app.get("/anime/:bangumiId/comments", async (c) => {
  const subjectId = Number(c.req.param("bangumiId"));
  if (!Number.isInteger(subjectId) || subjectId <= 0) {
    return c.json({ message: "无效的 Bangumi 条目 ID" }, 400);
  }
  const limit = Math.max(1, Math.min(20, Number(c.req.query("limit") ?? 10) || 10));
  const startOffset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const cacheKey = `${subjectId}:${startOffset}:${limit}`;
  const cached = animeCommentCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ANIME_COMMENT_CACHE_TTL_MS) {
    return c.json(cached.payload);
  }

  try {
    let offset = startOffset;
    let total = 0;
    let exhausted = false;
    const comments: AnimeCommentDto[] = [];

    for (let page = 0; page < ANIME_COMMENT_MAX_PAGES && comments.length < limit; page += 1) {
      const { data, total: fetchedTotal } = await fetchBangumiSubjectComments(subjectId, {
        limit: ANIME_COMMENT_PAGE_SIZE,
        offset,
      });
      total = fetchedTotal;
      if (data.length === 0) {
        exhausted = true;
        break;
      }
      for (const item of data) {
        // offset 逐条推进而不是按页推进：可能在一页中间就凑够了 limit，
        // 剩下的留给下一次请求，避免重复或漏掉吐槽。
        offset += 1;
        const comment = (item.comment ?? "").trim();
        if (comment.length < ANIME_COMMENT_MIN_LENGTH) continue;
        comments.push({
          id: item.id,
          nickname: item.user?.nickname ?? item.user?.username ?? "匿名",
          avatar: item.user?.avatar?.small ?? null,
          rate: typeof item.rate === "number" && item.rate > 0 ? item.rate : null,
          comment,
          updatedAt: typeof item.updatedAt === "number" ? new Date(item.updatedAt * 1000).toISOString() : null,
        });
        if (comments.length >= limit) break;
      }
      if (data.length < ANIME_COMMENT_PAGE_SIZE) {
        exhausted = true;
        break;
      }
    }

    const payload: AnimeCommentPayload = {
      total,
      comments,
      hasMore: !exhausted && offset < total,
      nextOffset: offset,
    };
    animeCommentCache.set(cacheKey, { at: Date.now(), payload });
    return c.json(payload);
  } catch (error) {
    console.warn(
      `bangumi subject ${subjectId} comments fetch failed:`,
      error instanceof Error ? error.message : error,
    );
    // 拿不到就返回空列表，别让详情弹窗跟着报错
    return c.json({ total: 0, comments: [], hasMore: false, nextOffset: startOffset });
  }
});

app.get("/friend-links", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select()
    .from(friendLinks)
    .where(eq(friendLinks.status, "published"))
    .orderBy(friendLinks.sortOrder, desc(friendLinks.createdAt));
  return c.json(
    rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  );
});

type SearchResultType = "post" | "page" | "moment" | "project" | "friend";

type SearchResult = {
  id: string;
  type: SearchResultType;
  title: string;
  excerpt: string | null;
  url: string;
  date: string | null;
  meta: string[];
};

function stripMarkdown(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/[#>*_~\-|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function excerptFor(value: string | null | undefined, keyword: string, maxLength = 140): string | null {
  const text = stripMarkdown(value ?? "");
  if (!text) return null;

  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  const index = lowerKeyword ? lowerText.indexOf(lowerKeyword) : -1;
  const start = index > 32 ? index - 32 : 0;
  const excerpt = text.slice(start, start + maxLength).trim();
  const prefix = start > 0 ? "..." : "";
  const suffix = start + maxLength < text.length ? "..." : "";
  return `${prefix}${excerpt}${suffix}`;
}

function includesKeyword(values: Array<string | null | undefined>, keyword: string): boolean {
  const lowerKeyword = keyword.toLowerCase();
  return values.some((value) => String(value ?? "").toLowerCase().includes(lowerKeyword));
}

app.get("/search", async (c) => {
  const db = c.get("db");
  const keyword = (c.req.query("q") || "").trim();
  const limit = Math.min(50, Math.max(1, Number(c.req.query("limit") || "30")));

  if (!keyword) {
    return c.json({ items: [], query: keyword, total: 0 });
  }

  const [postRows, pageRows, momentRows, projectRows, friendRows] = await Promise.all([
    db
      .select()
      .from(posts)
      .where(eq(posts.status, "published"))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(200),
    db
      .select()
      .from(pages)
      .where(eq(pages.status, "published"))
      .orderBy(desc(pages.updatedAt))
      .limit(80),
    db
      .select()
      .from(moments)
      .where(eq(moments.status, "published"))
      .orderBy(desc(moments.publishedAt), desc(moments.createdAt))
      .limit(120),
    db
      .select()
      .from(projects)
      .where(eq(projects.status, "published"))
      .orderBy(projects.sortOrder, desc(projects.createdAt))
      .limit(80),
    db
      .select()
      .from(friendLinks)
      .where(eq(friendLinks.status, "published"))
      .orderBy(friendLinks.sortOrder, desc(friendLinks.createdAt))
      .limit(120),
  ]);

  const results: SearchResult[] = [
    ...postRows
      .filter((post) =>
        includesKeyword([post.title, post.summary, post.category, post.tags, post.contentMd], keyword),
      )
      .map((post) => ({
        id: post.id,
        type: "post" as const,
        title: post.title,
        excerpt: excerptFor(post.summary || post.contentMd, keyword),
        url: `/blog/${post.slug}`,
        date: iso(post.publishedAt || post.createdAt),
        meta: [post.category, ...safeJson<string[]>(post.tags, [])].filter(Boolean) as string[],
      })),
    ...pageRows
      .filter((page) => includesKeyword([page.title, page.contentMd], keyword))
      .map((page) => ({
        id: page.id,
        type: "page" as const,
        title: page.title,
        excerpt: excerptFor(page.contentMd, keyword),
        url: `/${page.slug}`,
        date: iso(page.updatedAt),
        meta: ["页面"],
      })),
    ...momentRows
      .filter((moment) => includesKeyword([moment.contentMd, moment.location], keyword))
      .map((moment) => ({
        id: moment.id,
        type: "moment" as const,
        title: moment.location ? `瞬间 · ${moment.location}` : "瞬间",
        excerpt: excerptFor(moment.contentMd, keyword),
        url: "/moments",
        date: iso(moment.publishedAt || moment.createdAt),
        meta: moment.location ? [moment.location] : ["动态"],
      })),
    ...projectRows
      .filter((project) => includesKeyword([project.name, project.description, project.tags], keyword))
      .map((project) => ({
        id: project.id,
        type: "project" as const,
        title: project.name,
        excerpt: excerptFor(project.description, keyword),
        url: "/projects",
        date: iso(project.updatedAt),
        meta: safeJson<string[]>(project.tags, []),
      })),
    ...friendRows
      .filter((friend) => includesKeyword([friend.name, friend.description, friend.url], keyword))
      .map((friend) => ({
        id: friend.id,
        type: "friend" as const,
        title: friend.name,
        excerpt: excerptFor(friend.description || friend.url, keyword),
        url: friend.url,
        date: iso(friend.updatedAt),
        meta: ["友链"],
      })),
  ]
    .sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime())
    .slice(0, limit);

  return c.json({ items: results, query: keyword, total: results.length });
});

app.post("/friend-links/apply", async (c) => {
  const db = c.get("db");
  const parsed = ApplyFriendLinkSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ code: 400, message: "友链申请参数不合法" }, 400);
  await db.insert(friendLinks).values({
    name: parsed.data.name?.trim() || "",
    description: parsed.data.description?.trim() || null,
    url: parsed.data.url,
    avatarUrl: parsed.data.avatarUrl?.trim() || null,
    sortOrder: 0,
    status: "draft",
    updatedAt: new Date(),
  });
  return c.json({ success: true });
});

// page_views 建表只需执行一次：每个 Worker isolate 生命周期内复用，避免每个 PV 请求都跑两条 DDL
let pageViewsTableReady: Promise<void> | null = null;
function ensurePageViewsTable(db: DrizzleD1Database<typeof schema>) {
  pageViewsTableReady ??= (async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS page_views (id text PRIMARY KEY NOT NULL, path text NOT NULL, created_at integer DEFAULT (strftime('%s', 'now')) NOT NULL)",
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS page_views_created_at_idx ON page_views (created_at)",
    );
  })();
  return pageViewsTableReady;
}

app.post("/track", async (c) => {
  const db = c.get("db");
  let body: { path?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: true });
  }
  const path = typeof body.path === "string" ? body.path.slice(0, 200) : "";
  if (!path.startsWith("/") || path.startsWith("/admin")) return c.json({ ok: true });
  await ensurePageViewsTable(db);
  await db.insert(pageViews).values({ path, createdAt: new Date() });
  return c.json({ ok: true });
});

app.get("/activity", async (c) => {
  const db = c.get("db");
  const [postRows, momentRows] = await Promise.all([
    db
      .select({
        type: sql<string>`'post'`,
        title: posts.title,
        slug: posts.slug,
        summary: posts.summary,
        date: posts.publishedAt,
      })
      .from(posts)
      .where(eq(posts.status, "published"))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(20),
    db
      .select({
        type: sql<string>`'moment'`,
        title: moments.slug,
        slug: moments.slug,
        summary: moments.contentMd,
        date: moments.publishedAt,
      })
      .from(moments)
      .where(eq(moments.status, "published"))
      .orderBy(desc(moments.publishedAt), desc(moments.createdAt))
      .limit(20),
  ]);

  return c.json(
    [...postRows, ...momentRows]
      .map((item) => ({
        ...item,
        date: iso(item.date),
      }))
      .sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime()),
  );
});

export default app;
