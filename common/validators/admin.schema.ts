import { z } from "@hono/zod-openapi";

export const AdminListQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .transform((v) => Number(v ?? "1"))
    .pipe(z.number().int().min(1)),
  pageSize: z
    .string()
    .optional()
    .transform((v) => Number(v ?? "10"))
    .pipe(z.number().int().min(1).max(100)),
});

export const AdminPostPathSchema = z.object({
  id: z.string().min(1),
});

export const AdminCommentPathSchema = z.object({
  id: z.string().min(1),
});

export const AdminUserPathSchema = z.object({
  id: z.string().min(1),
});

export const CreatePostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(500).nullable().optional(),
  cover: z.string().trim().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  category: z.string().trim().max(80).nullable().optional(),
  contentMd: z.string().trim().min(1),
  status: z.enum(["draft", "published"]).default("draft"),
});

export const UpdatePostSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  slug: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().max(500).nullable().optional(),
  cover: z.string().trim().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  category: z.string().trim().max(80).nullable().optional(),
  contentMd: z.string().trim().min(1).optional(),
  status: z.enum(["draft", "published"]).optional(),
});

export const CreateMomentSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  contentMd: z.string().trim().min(1),
  location: z.string().trim().max(120).nullable().optional(),
  images: z.array(z.string().trim().min(1).max(1000)).max(20).default([]),
  status: z.enum(["draft", "published"]).default("published"),
});

export const UpdateMomentSchema = CreateMomentSchema.partial();

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).nullable().optional(),
  icon: z.string().trim().max(80).nullable().optional(),
  githubUrl: z.string().trim().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  status: z.enum(["draft", "published"]).default("published"),
});

export const UpdateProjectSchema = CreateProjectSchema.partial();

// 追番记录：watched/total 可空（连载中未知总集数），ratingX10 为空表示未评分。
// 用整数存十分制评分是刻意的：SQLite 没有 decimal，浮点会有 8.699999 之类的尾数。
export const CreateAnimeSchema = z.object({
  title: z.string().trim().min(1).max(160),
  season: z.string().trim().max(40).nullable().optional(),
  // Bangumi 原始播出日期，前台优先显示（比「2021 冬」信息更全）
  airDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "播出日期格式应为 YYYY-MM-DD")
    .nullable()
    .optional(),
  status: z.enum(["watching", "completed", "paused", "planned", "dropped"]).default("planned"),
  watched: z.number().int().min(0).max(9999).nullable().optional(),
  total: z.number().int().min(0).max(9999).nullable().optional(),
  ratingX10: z.number().int().min(0).max(100).nullable().optional(),
  // Bangumi 全站均分 ×10，只读展示用
  scoreX10: z.number().int().min(0).max(100).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  cover: z.string().trim().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).nullable().optional(),
  summary: z.string().trim().max(2000).nullable().optional(),
  bangumiId: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export const UpdateAnimeSchema = CreateAnimeSchema.partial();

export const CreatePageSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(160),
  contentMd: z.string().trim().min(1),
  status: z.enum(["draft", "published"]).default("published"),
});

export const UpdatePageSchema = CreatePageSchema.partial();

export const CreateFriendLinkSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).nullable().optional(),
  url: z.string().trim().min(1).max(1000),
  avatarUrl: z.string().trim().max(1000).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  status: z.enum(["draft", "published"]).default("published"),
});

export const UpdateFriendLinkSchema = CreateFriendLinkSchema.partial();

export const CreateNavItemSchema = z.object({
  label: z.string().trim().min(1).max(40),
  path: z.string().trim().min(1).max(1000),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  status: z.enum(["enabled", "disabled"]).default("enabled"),
});

export const UpdateNavItemSchema = CreateNavItemSchema.partial();

export const ReorderNavItemsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
});

// 友链申请：仅链接必填，其余信息交给后台 AI 自动抓取补充
export const ApplyFriendLinkSchema = CreateFriendLinkSchema.pick({
  url: true,
}).extend({
  name: z.string().trim().max(120).optional(),
  description: z.string().trim().max(300).optional(),
  avatarUrl: z.string().trim().max(1000).optional(),
});

export const UpdateCommentStatusSchema = z.object({
  status: z.enum(["visible", "hidden"]),
});

export const UpdateUserRoleSchema = z.object({
  role: z.enum(["user", "admin"]),
});

export const UpdateUserStatusSchema = z.object({
  status: z.enum(["active", "banned"]),
});

export const SiteConfigSchema = z.object({
  title: z.string().trim().min(1).max(120),
  faviconUrl: z.string().trim().max(1000),
  authorName: z.string().trim().min(1).max(80),
  bio: z.string().trim().max(500),
  navTitle: z.string().trim().max(40),
  navSuffix: z.string().trim().max(20),
  navAfter: z.string().trim().max(40),
  avatarUrl: z.string().trim().max(1000),
  bgImages: z.array(z.string().trim().min(1).max(1000)).max(20),
  defaultPostCover: z.string().trim().max(1000),
  heroEyebrow: z.string().trim().max(200),
  heroRole: z.string().trim().max(120),
  heroTitle: z.string().trim().max(300),
  heroLead: z.string().trim().max(300),
  social: z.object({
    github: z.string().trim().max(1000),
    demo: z.string().trim().max(1000),
    gitee: z.string().trim().max(1000),
    google: z.string().trim().max(1000),
    email: z.string().trim().max(200),
    qq: z.string().trim().max(80),
    wechat: z.string().trim().max(120),
  }),
  buildDate: z.string().trim().max(80),
  uptimeLabel: z.string().trim().max(120),
  footerBuiltWith: z.string().trim().max(120),
  footerBadges: z.array(z.object({ name: z.string().trim().min(1).max(80), color: z.string().trim().max(80) })).max(20),
  icpConfig: z.object({ name: z.string().trim().min(1).max(120), link: z.string().trim().min(1).max(1000) }).nullable(),
  friendLinkApplyFormat: z.string().trim().max(2000),
  aiConfig: z.object({
    apiKey: z.string().trim().max(4000),
    baseUrl: z.string().trim().min(1).max(1000),
    model: z.string().trim().min(1).max(120),
    visionModel: z.string().trim().max(120).default(""),
    systemPrompt: z.string().trim().max(4000),
  }),
  weatherConfig: z.object({
    enabled: z.boolean(),
    location: z.string().trim().max(120),
    apiKey: z.string().trim().max(4000),
    followVisitor: z.boolean(),
  }),
  bangumiConfig: z.object({
    username: z.string().trim().max(120),
    token: z.string().trim().max(4000),
  }),
});

export const ErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
});
