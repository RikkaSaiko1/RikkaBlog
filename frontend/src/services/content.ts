export type PostItem = {
  id: string;
  authorId: string;
  title: string;
  slug: string;
  summary: string | null;
  cover: string | null;
  tags: string[] | string | null;
  category: string | null;
  readingTime: number | null;
  viewCount: number;
  frontmatter: Record<string, unknown> | string | null;
  contentMd?: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ListResponse<T> = {
  items: T[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalViews?: number;
  };
};

export type MomentItem = {
  id: string;
  slug: string;
  contentMd: string;
  location: string | null;
  images: string[];
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ActivityItem = {
  type: "post" | "moment";
  title: string;
  slug: string;
  summary: string | null;
  date: string | null;
};

export type ProjectItem = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  githubUrl: string | null;
  github_url?: string | null;
  tags: string[];
};

export type FriendLinkItem = {
  id: string;
  name: string;
  description: string | null;
  url: string;
  avatarUrl: string | null;
};

export type NavItem = {
  id: string;
  label: string;
  path: string;
  sortOrder: number;
};

export type FriendLinkApplyPayload = {
  name: string;
  description: string;
  url: string;
  avatarUrl: string;
};

export type SearchResultType = "post" | "page" | "moment" | "project" | "friend";

export type SearchResultItem = {
  id: string;
  type: SearchResultType;
  title: string;
  excerpt: string | null;
  url: string;
  date: string | null;
  meta: string[];
};

export type SearchResponse = {
  items: SearchResultItem[];
  query: string;
  total: number;
};

export type WeatherNow = {
  temp?: string;
  feelsLike?: string;
  text?: string;
  icon?: string;
  windDir?: string;
  windScale?: string;
  humidity?: string;
  precip?: string;
};

export type WeatherResponse = {
  code?: string;
  updateTime?: string;
  now?: WeatherNow;
  // 服务端带回的和风反查城市名，优先于配置里的固定城市
  locationName?: string;
  // 这份天气是按什么定位算出来的：ip 访客 IP、fixed 后台填写的城市
  source?: "ip" | "fixed";
};

export type NeteaseTrack = {
  id: number;
  name: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  url: string;
};

export type NeteasePlaylist = {
  id: string;
  name: string;
  trackCount: number;
  tracks: NeteaseTrack[];
  // true = 实时接口全被风控/故障，这是上次成功时缓存的兜底数据
  degraded?: boolean;
  degradedReason?: string;
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message || "请求失败");
  }
  return response.json() as Promise<T>;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message || "请求失败");
  }
  return response.json() as Promise<T>;
}

export function normalizeTags(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export const contentApi = {
  track: (path: string) => {
    try {
      fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // 埋点失败不影响页面
    }
  },
  posts: (pageSize = 20) => getJson<ListResponse<PostItem>>(`/api/posts?page=1&pageSize=${pageSize}`),
  post: (slug: string) => getJson<PostItem & { contentMd: string }>(`/api/posts/${slug}`),
  reportView: (slug: string) => {
    // 文章页加载后显式上报一次浏览；失败静默忽略，不影响阅读
    try {
      void fetch(`/api/posts/${encodeURIComponent(slug)}/view`, { method: "POST", keepalive: true }).catch(() => {});
    } catch {
      /* ignore */
    }
  },
  search: (query: string) => getJson<SearchResponse>(`/api/search?q=${encodeURIComponent(query)}`),
  moments: () => getJson<MomentItem[]>("/api/moments"),
  activity: () => getJson<ActivityItem[]>("/api/activity"),
  page: (slug: string) => getJson<{ title: string; slug: string; contentMd: string }>(`/api/pages/${slug}`),
  projects: () => getJson<ProjectItem[]>("/api/projects"),
  anime: () => getJson<import("../config/animeList").AnimeEntry[]>("/api/anime"),
  animeComments: (bangumiId: number, limit = 10, offset = 0) =>
    getJson<import("../config/animeList").AnimeCommentResponse>(
      `/api/anime/${bangumiId}/comments?limit=${limit}&offset=${offset}`,
    ),
  // 站内「锐评」：读公开，写/删要登录（fetchWithAuth 由调用方传入）
  animeReviews: (bangumiId: number | string) =>
    getJson<import("../config/animeList").AnimeReview[]>(
      `/api/comments?targetType=anime&targetSlug=${encodeURIComponent(String(bangumiId))}`,
    ),
  friendLinks: () => getJson<FriendLinkItem[]>("/api/friend-links"),
  navigation: () => getJson<NavItem[]>("/api/navigation"),
  weather: (location: string) =>
    getJson<WeatherResponse>(`/api/weather${location ? `?location=${encodeURIComponent(location)}` : ""}`),
  neteasePlaylist: (id: string) => getJson<NeteasePlaylist>(`/api/music/playlist?id=${encodeURIComponent(id)}`),
  refreshNeteasePlaylist: (id: string) =>
    getJson<NeteasePlaylist>(`/api/music/playlist?id=${encodeURIComponent(id)}&refresh=1`),
  applyFriendLink: (body: FriendLinkApplyPayload) => postJson<{ success: true }>("/api/friend-links/apply", body),
};
