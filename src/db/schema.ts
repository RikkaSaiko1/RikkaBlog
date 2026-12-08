import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { createId } from "@paralleldrive/cuid2";
import { sql } from "drizzle-orm";

export const users = sqliteTable(
  "users",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    githubId: text("github_id").notNull().unique(),
    username: text("username").notNull(),
    email: text("email"),
    avatarUrl: text("avatar_url"),
    apiKey: text("api_key")
      .notNull()
      .unique()
      .$defaultFn(() => `ak-${createId()}`),
    role: text("role", { enum: ["user", "admin"] }).notNull().default("user"),
    status: text("status", { enum: ["active", "banned"] }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("users_github_id_idx").on(table.githubId), index("users_api_key_idx").on(table.apiKey)],
);

export const userSessions = sqliteTable(
  "user_sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionToken: text("session_token").notNull().unique(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("user_sessions_session_token_idx").on(table.sessionToken),
    index("user_sessions_user_id_idx").on(table.userId),
  ],
);

export const posts = sqliteTable(
  "posts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    slug: text("slug").notNull().unique(),
    summary: text("summary"),
    cover: text("cover"),
    tags: text("tags"),
    category: text("category"),
    readingTime: integer("reading_time"),
    viewCount: integer("view_count").notNull().default(0),
    frontmatter: text("frontmatter"),
    contentMd: text("content_md").notNull(),
    status: text("status", { enum: ["draft", "published"] }).notNull().default("draft"),
    publishedAt: integer("published_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [
    index("posts_author_id_idx").on(table.authorId),
    index("posts_status_published_at_idx").on(table.status, table.publishedAt),
    index("posts_slug_idx").on(table.slug),
    index("posts_category_idx").on(table.category),
  ],
);

export const moments = sqliteTable(
  "moments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    slug: text("slug").notNull().unique(),
    contentMd: text("content_md").notNull(),
    location: text("location"),
    images: text("images"),
    frontmatter: text("frontmatter"),
    status: text("status", { enum: ["draft", "published"] }).notNull().default("published"),
    publishedAt: integer("published_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [
    index("moments_status_published_at_idx").on(table.status, table.publishedAt),
    index("moments_slug_idx").on(table.slug),
  ],
);

export const pages = sqliteTable(
  "pages",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    contentMd: text("content_md").notNull(),
    frontmatter: text("frontmatter"),
    status: text("status", { enum: ["draft", "published"] }).notNull().default("published"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("pages_slug_idx").on(table.slug), index("pages_status_idx").on(table.status)],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull(),
    description: text("description"),
    icon: text("icon"),
    githubUrl: text("github_url"),
    tags: text("tags"),
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status", { enum: ["draft", "published"] }).notNull().default("published"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("projects_status_sort_idx").on(table.status, table.sortOrder)],
);

export const friendLinks = sqliteTable(
  "friend_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull(),
    description: text("description"),
    url: text("url").notNull(),
    avatarUrl: text("avatar_url"),
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status", { enum: ["draft", "published"] }).notNull().default("published"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("friend_links_status_sort_idx").on(table.status, table.sortOrder)],
);

export const navItems = sqliteTable(
  "nav_items",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    label: text("label").notNull(),
    path: text("path").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status", { enum: ["enabled", "disabled"] }).notNull().default("enabled"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("nav_items_status_sort_idx").on(table.status, table.sortOrder)],
);

export const comments = sqliteTable(
  "comments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    postId: text("post_id").references(() => posts.id, { onDelete: "cascade" }),
    // post = 文章评论；anime = 追番页的站内「锐评」（target_slug 存 bangumiId 或条目 id）
    targetType: text("target_type", { enum: ["post", "anime"] }).notNull().default("post"),
    targetSlug: text("target_slug"),
    parentId: text("parent_id"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    status: text("status", { enum: ["visible", "hidden"] }).notNull().default("visible"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [
    index("comments_post_id_created_at_idx").on(table.postId, table.createdAt),
    index("comments_target_created_at_idx").on(table.targetType, table.targetSlug, table.createdAt),
    index("comments_parent_id_idx").on(table.parentId),
    index("comments_user_id_idx").on(table.userId),
    index("comments_status_idx").on(table.status),
  ],
);

export const pageViews = sqliteTable(
  "page_views",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    path: text("path").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("page_views_created_at_idx").on(table.createdAt)],
);

export const siteSettings = sqliteTable("site_settings", {
  key: text("key").primaryKey().notNull(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(strftime('%s', 'now'))`),
});

export const aiLogs = sqliteTable(
  "ai_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    actorUserId: text("actor_user_id"),
    actorName: text("actor_name").notNull(),
    // 触发来源：chat=编辑器问答 / polish-moment / complete-post / project / page / friend / comment-moderate / report-review
    feature: text("feature").notNull(),
    model: text("model"),
    requestText: text("request_text"),
    responseText: text("response_text"),
    ok: integer("ok", { mode: "boolean" }).notNull().default(true),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("ai_logs_created_at_idx").on(table.createdAt)],
);

export const adminActivityLogs = sqliteTable(
  "admin_activity_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    label: text("label").notNull(),
    summary: text("summary").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("admin_activity_logs_created_at_idx").on(table.createdAt)],
);

// 追番记录：后台可增删改，前台 /anime 页按 status 分组展示。
// watched/total 允许为空：连载中的番往往还不知道总集数。
export const animeEntries = sqliteTable(
  "anime_entries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    title: text("title").notNull(),
    season: text("season"),
    // Bangumi 原始播出日期（如 2021-01-09）。season 只保留「年 + 季」，
    // 完整日期单独存一列，前台优先展示这个。
    airDate: text("air_date"),
    status: text("status", { enum: ["watching", "completed", "paused", "planned", "dropped"] })
      .notNull()
      .default("planned"),
    watched: integer("watched"),
    total: integer("total"),
    // 评分用整数存「十分制的十倍」，避免 SQLite 没有 decimal 时浮点误差；
    // null 表示没打分，和 0 分要区分开。
    ratingX10: integer("rating_x10"),
    // Bangumi 全站均分 ×10（62 = 6.2 分），只做展示，不参与回写。
    scoreX10: integer("score_x10"),
    note: text("note"),
    cover: text("cover"),
    // 类型标签（JSON 数组）与条目简介，来自 Bangumi，前台可展示
    tags: text("tags", { mode: "json" }).$type<string[]>(),
    summary: text("summary"),
    // Bangumi 条目 ID：有值说明这条是从 bgm.tv 同步来的，前台会挂外链。
    bangumiId: integer("bangumi_id"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
  },
  (table) => [index("anime_entries_status_sort_idx").on(table.status, table.sortOrder)],
);
