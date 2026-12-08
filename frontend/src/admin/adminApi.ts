import { fetchWithAuth } from "../hooks/useAuth";
import { SiteConfig } from "../config/siteConfig";

export type Status = "draft" | "published";

export type AdminStatKey = "posts" | "moments" | "projects" | "pages" | "friendLinks" | "comments" | "users" | "anime";

export type AdminStats = Record<AdminStatKey, number> & {
  trends: Record<AdminStatKey, { recent: number; previous: number }>;
};

export type AdminAnalytics = {
  days: Array<{ date: string; count: number }>;
  total: number;
};

export type AdminActivityItem = {
  type: "post" | "comment" | "moment" | "friend" | "delete" | "anime";
  label?: string;
  text: string;
  date: string;
};

export type AdminUsage = {
  configured: boolean;
  workers?: { requests24h: number; errors24h: number; requests30d: number };
  r2?: { operations30d: number; storageBytes: number; objectCount: number };
  limits: {
    workersFreeRequestsPerDay: number;
    workersFreeRequestsPerMonth: number;
    r2FreeStorageBytes: number;
  };
};

export type ListResponse<T> = {
  items: T[];
  pagination?: { page: number; pageSize: number; total: number };
};

export type AdminPost = {
  id: string;
  title: string;
  slug: string;
  summary: string | null;
  cover: string | null;
  tags: string[];
  category: string | null;
  contentMd: string;
  viewCount: number;
  status: Status;
  publishedAt: string | null;
  updatedAt: string;
};

export type PostTaxonomy = {
  categories: string[];
  tags: string[];
};

export type AiChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type AiPostContext = {
  title: string;
  slug: string;
  summary: string;
  category: string;
  tags: string[];
  contentMd: string;
};

export type AiCompletionField = "titles" | "slug" | "summary" | "category" | "tags";

export type AiCompletePostResponse = {
  titles?: string[];
  slug?: string;
  summary?: string;
  category?: string;
  tags?: string[];
};

export type AiPolishMomentMode = "polish" | "expand" | "condense";

export type AiCompleteProjectResponse = {
  name: string;
  description: string;
  tags: string[];
  icon?: string;
  githubUrl?: string;
};

export type AiPolishPageResponse = {
  contentMd: string;
};

export type AiFillFriendLinkResponse = {
  name: string;
  description: string;
  avatarUrl?: string | null;
};

export type AdminMoment = {
  id: string;
  slug: string;
  contentMd: string;
  location: string | null;
  images: string[];
  status: Status;
  publishedAt: string | null;
  updatedAt: string;
};

export type AdminProject = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  githubUrl: string | null;
  tags: string[];
  sortOrder: number;
  status: Status;
  updatedAt: string;
};

export type AnimeStatusValue = "watching" | "completed" | "paused" | "planned" | "dropped";

export type AdminAnime = {
  id: string;
  title: string;
  season: string | null;
  // Bangumi 原始播出日期（YYYY-MM-DD），前台优先显示
  airDate: string | null;
  status: AnimeStatusValue;
  watched: number | null;
  total: number | null;
  // 十分制 ×10 的整数（92 = 9.2 分）；null 表示未评分
  ratingX10: number | null;
  // Bangumi 全站均分 ×10（62 = 6.2 分）；只做展示
  scoreX10: number | null;
  note: string | null;
  cover: string | null;
  // 类型标签与条目简介，来自 Bangumi
  tags: string[] | null;
  summary: string | null;
  // Bangumi 条目 ID；有值说明这条是从 bgm.tv 同步来的
  bangumiId: number | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

// 新建/编辑番剧时提交的字段。scoreX10 是 Bangumi 全站均分，
// 由同步或导入写入，手动编辑表单不改它，所以这里可选。
// season 不再由表单提交（由播出日期派生），提交时可省略。
export type AnimePayload = Omit<AdminAnime, "id" | "createdAt" | "updatedAt" | "scoreX10" | "season" | "sortOrder"> & {
  scoreX10?: number | null;
  season?: string | null;
  sortOrder?: number;
};

export type AdminBangumiSearchItem = {
  id: number;
  name: string;
  nameCn: string;
  airDate: string;
  // 总集数（Bangumi 未收录时为 null）
  eps: number | null;
  // TV / WEB / OVA 等
  platform: string;
  // Bangumi 全站均分，仅用于挑选时参考
  score: number | null;
  cover: string | null;
  // 条目简介（v0 搜索接口带 summary）
  summary: string;
  // 类型标签（最多 6 个）
  tags: string[];
};

export type AdminBangumiSyncResult = {
  created: number;
  updated: number;
  total: number;
  removed: number;
};

export type AdminBangumiPushResult = {
  success: boolean;
  bangumiId: number;
  collection: {
    type?: number;
    rate?: number;
    comment?: string;
  };
  // 本次对齐到 Bangumi 的已看集数，0 表示没动进度
  episodes: number;
};

export type AdminBangumiPushAllResult = {
  // 成功推送到 bgm.tv 的条数
  pushed: number;
  // 本地有记录但没关联 Bangumi 条目，直接跳过
  skipped: number;
  failed: number;
  // 本次尝试推送的总条数（= pushed + failed）
  total: number;
  errors: Array<{ title: string; bangumiId: number; message: string }>;
};

export type AdminPageItem = {
  id: string;
  slug: string;
  title: string;
  contentMd: string;
  status: Status;
  updatedAt: string;
};

export type AdminFriendLink = {
  id: string;
  name: string;
  description: string | null;
  url: string;
  avatarUrl: string | null;
  sortOrder: number;
  status: Status;
  updatedAt: string;
};

export type AdminNavItem = {
  id: string;
  label: string;
  path: string;
  sortOrder: number;
  status: "enabled" | "disabled";
  updatedAt: string;
};

export type AdminCommentItem = {
  id: string;
  content: string;
  status: "visible" | "hidden";
  username: string;
  targetType: "post" | "anime";
  targetSlug: string | null;
  postTitle: string | null;
  animeTitle: string | null;
  createdAt: string;
};

export type AdminUser = {
  id: string;
  username: string;
  email: string | null;
  role: "user" | "admin";
  status: "active" | "banned";
  isOwner: boolean;
};

export type AdminUsersResponse = {
  items: AdminUser[];
  ownerId: string | null;
  pagination?: { page: number; pageSize: number; total: number };
};

// 「检测歌单」返回的逐阶段诊断结果（与后端 diagnoseNeteasePlaylist 一致）。
// node 是 Cloudflare 出口机房（如 HKG/HK）：网易云按区域限制版权，不知道节点就无法判断是谁在拦。
export type NeteaseDiagnoseStage = {
  stage: string;
  offset: number;
  returned: number;
  withUrl?: number;
};

export type NeteaseDiagnose = {
  id: string;
  outboundIp: string | null;
  playlistName: string | null;
  detailCode: number | null;
  trackIds: number;
  metaCount: number;
  urlCount: number;
  deniedByCode: Record<string, number>;
  stages: NeteaseDiagnoseStage[];
  verdict: string;
  node: string | null;
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetchWithAuth(url, init);
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message || "请求失败");
  }
  return response.json() as Promise<T>;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export const adminApi = {
  stats: () => request<AdminStats>("/api/admin/stats"),
  analytics: () => request<AdminAnalytics>("/api/admin/analytics"),
  activity: () => request<{ items: AdminActivityItem[] }>("/api/admin/activity"),
  usage: () => request<AdminUsage>("/api/admin/usage"),
  siteConfig: () => request<SiteConfig>("/api/admin/site-config"),
  updateSiteConfig: (body: SiteConfig) => request<SiteConfig>("/api/admin/site-config", json("PUT", body)),
  posts: () => request<ListResponse<AdminPost>>("/api/admin/posts?page=1&pageSize=100"),
  postTaxonomy: () => request<PostTaxonomy>("/api/admin/post-taxonomy"),
  post: async (id: string) => {
    const data = await request<ListResponse<AdminPost>>("/api/admin/posts?page=1&pageSize=100");
    const post = data.items.find((item) => item.id === id);
    if (!post) throw new Error("文章不存在");
    return post;
  },
  createPost: (body: Omit<AdminPost, "id" | "publishedAt" | "updatedAt" | "viewCount">) => request<AdminPost>("/api/admin/posts", json("POST", body)),
  updatePost: (id: string, body: Partial<Omit<AdminPost, "id" | "publishedAt" | "updatedAt" | "viewCount">>) => request<AdminPost>(`/api/admin/posts/${id}`, json("PATCH", body)),
  deletePost: (id: string) => request<{ success: true }>(`/api/admin/posts/${id}`, { method: "DELETE" }),
  aiChat: (messages: AiChatMessage[], context: AiPostContext) =>
    request<{ reply: string }>("/api/ai/chat", json("POST", { messages, context })),
  completePost: (fields: AiCompletionField[], context: AiPostContext, postId?: string) =>
    request<AiCompletePostResponse>("/api/ai/complete-post", json("POST", { fields, context, postId })),
  aiPolishMoment: (contentMd: string, mode: AiPolishMomentMode) =>
    request<{ contentMd: string }>("/api/ai/polish-moment", json("POST", { contentMd, mode })),
  aiCompleteProject: (text: string) =>
    request<AiCompleteProjectResponse>("/api/ai/complete-project", json("POST", { text })),
  aiPolishPage: (contentMd: string) =>
    request<AiPolishPageResponse>("/api/ai/polish-page", json("POST", { contentMd })),
  aiGeneratePage: (title: string) =>
    request<{ slug: string; contentMd: string }>("/api/ai/generate-page", json("POST", { title })),
  aiFillFriendLink: (url: string) =>
    request<AiFillFriendLinkResponse>("/api/ai/fill-friend-link", json("POST", { url })),
  aiModels: () => request<{ models: string[] }>("/api/ai/models"),
  // 上传文章图片到 R2：FormData 不手动设 Content-Type，让浏览器自动带 boundary
  uploadImage: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ url: string }>("/api/uploads/image", { method: "POST", body: form });
  },
  moments: () => request<ListResponse<AdminMoment>>("/api/admin/moments"),
  createMoment: (body: Omit<AdminMoment, "id" | "publishedAt" | "updatedAt">) => request<AdminMoment>("/api/admin/moments", json("POST", body)),
  updateMoment: (id: string, body: Partial<Omit<AdminMoment, "id" | "publishedAt" | "updatedAt">>) => request<AdminMoment>(`/api/admin/moments/${id}`, json("PATCH", body)),
  deleteMoment: (id: string) => request<{ success: true }>(`/api/admin/moments/${id}`, { method: "DELETE" }),
  projects: () => request<ListResponse<AdminProject>>("/api/admin/projects"),
  createProject: (body: Omit<AdminProject, "id" | "updatedAt">) => request<AdminProject>("/api/admin/projects", json("POST", body)),
  updateProject: (id: string, body: Partial<Omit<AdminProject, "id" | "updatedAt">>) => request<AdminProject>(`/api/admin/projects/${id}`, json("PATCH", body)),
  deleteProject: (id: string) => request<{ success: true }>(`/api/admin/projects/${id}`, { method: "DELETE" }),
  anime: () => request<ListResponse<AdminAnime>>("/api/admin/anime"),
  createAnime: (body: AnimePayload) => request<AdminAnime>("/api/admin/anime", json("POST", body)),
  updateAnime: (id: string, body: Partial<AnimePayload>) =>
    request<AdminAnime>(`/api/admin/anime/${id}`, json("PATCH", body)),
  deleteAnime: (id: string) => request<{ success: true; bgmCancelled: boolean }>(`/api/admin/anime/${id}`, { method: "DELETE" }),
  searchBangumi: (q: string) =>
    request<{ items: AdminBangumiSearchItem[] }>(`/api/admin/anime/bangumi/search?q=${encodeURIComponent(q)}`),
  importBangumi: (subjectId: number) =>
    request<{ item: AdminAnime; created: boolean }>(`/api/admin/anime/bangumi/${subjectId}`, { method: "POST" }),
  syncBangumi: () => request<AdminBangumiSyncResult>("/api/admin/anime/bangumi/sync", { method: "POST" }),
  pushAllAnimeToBangumi: () =>
    request<AdminBangumiPushAllResult>("/api/admin/anime/bangumi/push-all", { method: "POST" }),
  pushAnimeToBangumi: (id: string) =>
    request<AdminBangumiPushResult>(`/api/admin/anime/${id}/push`, { method: "POST" }),
  pages: () => request<ListResponse<AdminPageItem>>("/api/admin/pages"),
  createPage: (body: Omit<AdminPageItem, "id" | "updatedAt">) => request<AdminPageItem>("/api/admin/pages", json("POST", body)),
  updatePage: (id: string, body: Partial<Omit<AdminPageItem, "id" | "updatedAt">>) => request<AdminPageItem>(`/api/admin/pages/${id}`, json("PATCH", body)),
  deletePage: (id: string) => request<{ success: true }>(`/api/admin/pages/${id}`, { method: "DELETE" }),
  friendLinks: () => request<ListResponse<AdminFriendLink>>("/api/admin/friend-links"),
  createFriendLink: (body: Omit<AdminFriendLink, "id" | "updatedAt">) => request<AdminFriendLink>("/api/admin/friend-links", json("POST", body)),
  updateFriendLink: (id: string, body: Partial<Omit<AdminFriendLink, "id" | "updatedAt">>) => request<AdminFriendLink>(`/api/admin/friend-links/${id}`, json("PATCH", body)),
  deleteFriendLink: (id: string) => request<{ success: true }>(`/api/admin/friend-links/${id}`, { method: "DELETE" }),
  navItems: () => request<ListResponse<AdminNavItem>>("/api/admin/nav-items"),
  createNavItem: (body: Omit<AdminNavItem, "id" | "updatedAt">) => request<AdminNavItem>("/api/admin/nav-items", json("POST", body)),
  updateNavItem: (id: string, body: Partial<Omit<AdminNavItem, "id" | "updatedAt">>) => request<AdminNavItem>(`/api/admin/nav-items/${id}`, json("PATCH", body)),
  reorderNavItems: (ids: string[]) => request<{ success: true }>("/api/admin/nav-items/reorder", json("PATCH", { ids })),
  deleteNavItem: (id: string) => request<{ success: true }>(`/api/admin/nav-items/${id}`, { method: "DELETE" }),
  comments: (page = 1, targetType?: "post" | "anime") =>
    request<ListResponse<AdminCommentItem>>(
      `/api/admin/comments?page=${page}&pageSize=100${targetType ? `&targetType=${targetType}` : ""}`,
    ),
  updateComment: (id: string, status: "visible" | "hidden") => request<AdminCommentItem>(`/api/admin/comments/${id}`, json("PATCH", { status })),
  deleteComment: (id: string) =>
    request<{ success: true; message: string }>(`/api/comments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  users: () => request<AdminUsersResponse>("/api/admin/users?page=1&pageSize=100"),
  updateUserRole: (id: string, role: "user" | "admin") => request<AdminUser>(`/api/admin/users/${id}/role`, json("PATCH", { role })),
  updateUserStatus: (id: string, status: "active" | "banned") => request<AdminUser>(`/api/admin/users/${id}/status`, json("PATCH", { status })),
  // 歌单诊断：后台手动触发，逐阶段回报取数情况（不走缓存，探测性质）
  neteaseDiagnose: (id: string) =>
    request<NeteaseDiagnose>(`/api/admin/music/playlist-diagnose?id=${encodeURIComponent(id)}`),
};

export function splitLines(value: string): string[] {
  return value
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function joinLines(values: string[] | null | undefined): string {
  return (values ?? []).join("\n");
}
