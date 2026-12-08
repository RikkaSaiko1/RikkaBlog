// Bangumi（bgm.tv）番组计划接入。
//
// 读：按标题搜索条目、按 ID 取条目详情、读某个用户的收藏列表。
// 写：把本地追番记录推回 Bangumi（收藏状态 / 评分 / 感想 / 看到第几集）。
// 前端不直连 api.bgm.tv（CORS + 必须带 User-Agent），一律走这里的代理。
//
// 注意：Bangumi 接口不带 User-Agent 会直接 403，这是硬性要求。

export const BANGUMI_API_BASE = "https://api.bgm.tv";

// 吐槽（短评）只有 Bangumi 新前端的 p1 接口提供：
// v0 的 /v0/subjects/{id}/comments 是 404，旧版 /subject/{id}/comments 返回假 200 空错误。
export const BANGUMI_NEXT_API_BASE = "https://next.bgm.tv";

const BANGUMI_USER_AGENT = "RikkaBlog/1.0 (https://github.com/RikkaSaiko1/RikkaBlog)";

// Bangumi 收藏类型：1 想看 / 2 看过 / 3 在看 / 4 搁置 / 5 抛弃
export const BANGUMI_COLLECTION_TYPES = [1, 2, 3, 4, 5] as const;

export type BangumiCollectionType = (typeof BANGUMI_COLLECTION_TYPES)[number];

export type AnimeStatusValue = "watching" | "completed" | "paused" | "planned" | "dropped";

export type BangumiImages = {
  large?: string;
  common?: string;
  medium?: string;
  small?: string;
  grid?: string;
};

export type BangumiSubject = {
  id: number;
  name: string;
  name_cn?: string;
  date?: string;
  eps?: number;
  total_episodes?: number;
  images?: BangumiImages;
  rating?: { score?: number };
  // 收藏列表里内嵌的 subject 会带全站均分，条目详情端点是 rating.score
  score?: number;
  // 条目详情端点是完整简介，收藏列表里叫 short_summary（约 360 字截断）
  summary?: string;
  short_summary?: string;
  tags?: Array<{ name: string }>;
};

export type BangumiCollection = {
  subject_id: number;
  subject_type: number;
  ep_status: number;
  type: BangumiCollectionType;
  rate: number;
  comment: string | null;
  subject: BangumiSubject;
};

export type BangumiSearchItem = {
  id: number;
  name: string;
  name_cn?: string;
  date?: string;
  eps?: number;
  platform?: string;
  rating?: { score?: number };
  images?: BangumiImages;
  summary?: string;
  tags?: Array<{ name: string }>;
};

// 吐槽（短评）：来自 next.bgm.tv 的 p1 接口
export type BangumiComment = {
  id: number;
  user?: {
    id?: number;
    username?: string;
    nickname?: string;
    avatar?: { small?: string; medium?: string; large?: string };
  };
  // 写这条吐槽时该用户的收藏状态：2 看过 / 3 在看 / 4 搁置 / 5 抛弃
  type?: number;
  // 0-10 整数，0 表示没打分
  rate?: number;
  comment?: string;
  // Unix 秒
  updatedAt?: number;
};

// 从 Bangumi 条目/收藏换算出来的追番记录，字段与 anime_entries 一一对应
export type BangumiAnimeDraft = {
  bangumiId: number;
  title: string;
  season: string | null;
  airDate: string | null;
  status: AnimeStatusValue;
  watched: number | null;
  total: number | null;
  ratingX10: number | null;
  scoreX10: number | null;
  note: string | null;
  cover: string | null;
  // 条目简介与类型标签，来自 Bangumi；收藏接口只给截断版，同步时会用详情端点补全
  summary: string | null;
  tags: string[] | null;
};

type FetchOptions = {
  token?: string | null;
  timeoutMs?: number;
};

type RequestOptions = FetchOptions & {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  // 少数接口（p1 吐槽）不在 api.bgm.tv 上，允许换 base
  base?: string;
};

async function bangumiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "User-Agent": BANGUMI_USER_AGENT,
    Accept: "application/json",
  };
  const token = options.token?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const method = options.method ?? "GET";
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  init.signal = controller.signal;

  let response: Response;
  try {
    response = await fetch(`${options.base ?? BANGUMI_API_BASE}${path}`, init);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Bangumi 接口请求超时，请稍后重试");
    }
    throw new Error(`无法访问 Bangumi 接口: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    if (response.status === 404) throw new Error("Bangumi 上没有找到对应内容");
    if (response.status === 401 || response.status === 403) {
      throw new Error("Bangumi 拒绝访问，请检查用户名是否存在，或补充 Access Token");
    }
    if (response.status === 400) {
      // Bangumi 的错误体形如 { title, description }，能带上就带上，方便定位
      const detail = await response.text().catch(() => "");
      throw new Error(`Bangumi 拒绝了这次操作${detail ? `：${detail.slice(0, 200)}` : ""}`);
    }
    throw new Error(`Bangumi 接口返回 ${response.status}`);
  }

  // 写接口成功时返回 204 且没有响应体，直接 json() 会抛错
  if (response.status === 204 || response.headers.get("content-length") === "0") {
    return undefined as T;
  }

  return (await response.json()) as T;
}

// 按关键词搜索动画条目。
// 旧版 /search/subject/{kw} 只返回 id/name/name_cn/封面，没有集数和放送日期，
// 后台想「搜到就能直接建记录」就必须有这些字段，所以改用 v0 的 POST 搜索接口。
// limit 只能通过查询串传（放 body 里会被忽略），上限 20。
export async function searchBangumiSubjects(keyword: string, limit = 10): Promise<BangumiSearchItem[]> {
  const trimmed = keyword.trim();
  if (!trimmed) return [];
  const pageSize = Math.max(1, Math.min(20, Math.round(limit)));
  const payload = await bangumiFetch<{ total?: number; data?: BangumiSearchItem[] }>(
    `/v0/search/subjects?limit=${pageSize}`,
    {
      method: "POST",
      body: { keyword: trimmed, filter: { type: [2] } },
    },
  );
  return Array.isArray(payload.data) ? payload.data : [];
}

export async function fetchBangumiSubject(id: number, options: FetchOptions = {}): Promise<BangumiSubject> {
  return bangumiFetch<BangumiSubject>(`/v0/subjects/${id}`, options);
}

// 条目吐槽（短评）。走 p1 接口，默认顺序就是 updatedAt 倒序，也就是最新的在前；
// sort / sort=created / sort=updated 都是无效参数，改了也不影响顺序，别加。
export async function fetchBangumiSubjectComments(
  subjectId: number,
  options: FetchOptions & { limit?: number; offset?: number } = {},
): Promise<{ data: BangumiComment[]; total: number }> {
  const limit = Math.max(1, Math.min(20, options.limit ?? 5));
  const offset = Math.max(0, options.offset ?? 0);
  const payload = await bangumiFetch<{ data?: BangumiComment[]; total?: number }>(
    `/p1/subjects/${subjectId}/comments?limit=${limit}&offset=${offset}`,
    { ...options, base: BANGUMI_NEXT_API_BASE },
  );
  return {
    data: Array.isArray(payload.data) ? payload.data : [],
    total: typeof payload.total === "number" ? payload.total : 0,
  };
}

export async function fetchBangumiCollections(
  username: string,
  type: BangumiCollectionType,
  options: FetchOptions & { limit?: number; offset?: number } = {},
): Promise<{ data: BangumiCollection[]; total: number }> {
  const name = username.trim();
  if (!name) throw new Error("Bangumi 用户名不能为空");
  const limit = Math.max(1, Math.min(50, options.limit ?? 50));
  const offset = Math.max(0, options.offset ?? 0);
  const path = `/v0/users/${encodeURIComponent(name)}/collections?subject_type=2&type=${type}&limit=${limit}&offset=${offset}`;
  const payload = await bangumiFetch<{ data?: BangumiCollection[]; total?: number }>(path, options);
  return {
    data: Array.isArray(payload.data) ? payload.data : [],
    total: typeof payload.total === "number" ? payload.total : 0,
  };
}

// 拉全部收藏（分页累加）。singlePage 用于测试时只取一页。
export async function fetchAllBangumiCollections(
  username: string,
  options: FetchOptions & { types?: readonly BangumiCollectionType[]; pageSize?: number } = {},
): Promise<BangumiCollection[]> {
  const types = options.types ?? BANGUMI_COLLECTION_TYPES;
  const pageSize = Math.max(1, Math.min(50, options.pageSize ?? 50));
  const collected: BangumiCollection[] = [];

  for (const type of types) {
    let offset = 0;
    // 兜底上限，避免接口 total 异常时无限翻页
    for (let page = 0; page < 40; page += 1) {
      const { data, total } = await fetchBangumiCollections(username, type, { ...options, limit: pageSize, offset });
      collected.push(...data);
      offset += data.length;
      if (data.length < pageSize) break;
      if (total > 0 && offset >= total) break;
    }
  }

  return collected;
}

function seasonFromDate(date: string | undefined | null): string | null {
  const match = /^(\d{4})-(\d{2})/.exec((date ?? "").trim());
  if (!match) return null;
  const month = Number(match[2]);
  const season = month <= 3 ? "冬" : month <= 6 ? "春" : month <= 9 ? "夏" : "秋";
  return `${match[1]} ${season}`;
}

// Bangumi 的 date 有时只给到年（"2021"）或年月（"2021-01"），
// 补齐成 YYYY-MM-DD 才能直接展示成完整时间。
export function normalizeAirDate(date: string | undefined | null): string | null {
  const match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec((date ?? "").trim());
  if (!match) return null;
  const [, year, month, day] = match;
  if (!month) return `${year}-01-01`;
  if (!day) return `${year}-${month}-01`;
  return `${year}-${month}-${day}`;
}

// 全站均分：收藏列表内嵌 subject 用 score，条目详情用 rating.score，两边都取。
function scoreX10FromSubject(subject: BangumiSubject): number | null {
  const score = typeof subject.score === "number" ? subject.score : subject.rating?.score;
  if (typeof score !== "number" || !Number.isFinite(score) || score <= 0) return null;
  return Math.round(score * 10);
}

function pickCover(images: BangumiImages | undefined): string | null {
  if (!images) return null;
  return images.common || images.large || images.medium || images.small || images.grid || null;
}

// 简介：详情端点给 summary，收藏列表里是截断过的 short_summary，两者取其一。
// Bangumi 的中文简介后面会跟「[简介原文]」再接一整段日文，弹窗里塞两段太长，只留中文。
function pickSummary(subject: BangumiSubject): string | null {
  const raw = (subject.summary || subject.short_summary || "").trim();
  if (!raw) return null;
  const chinese = raw.split(/\[\s*简介原文\s*\]/)[0].trim();
  return chinese || raw;
}

// 类型标签：只留名字，去掉空白和重复，最多 8 个（详情弹窗里再多就挤了）。
function pickTags(subject: BangumiSubject): string[] | null {
  const names = (Array.isArray(subject.tags) ? subject.tags : [])
    .map((tag) => (tag?.name ?? "").trim())
    .filter(Boolean);
  const unique = [...new Set(names)].slice(0, 8);
  return unique.length > 0 ? unique : null;
}

// Bangumi 的收藏类型 → 本项目的四种状态。
// 5（抛弃）没有对应状态，归到搁置，避免同步时静默丢条目。
const STATUS_BY_COLLECTION_TYPE: Record<BangumiCollectionType, AnimeStatusValue> = {
  1: "planned",
  2: "completed",
  3: "watching",
  4: "paused",
  5: "dropped",
};

export function mapCollectionToAnime(collection: BangumiCollection): BangumiAnimeDraft | null {
  const subject = collection.subject;
  if (!subject || typeof subject.id !== "number") return null;

  const title = (subject.name_cn || subject.name || "").trim();
  if (!title) return null;

  const totalEpisodes = subject.eps ?? subject.total_episodes ?? null;
  const watched = collection.ep_status > 0 ? collection.ep_status : null;
  const rate = collection.rate;
  const comment = (collection.comment ?? "").trim();

  return {
    bangumiId: subject.id,
    title,
    season: seasonFromDate(subject.date),
    airDate: normalizeAirDate(subject.date),
    status: STATUS_BY_COLLECTION_TYPE[collection.type] ?? "planned",
    watched,
    total: totalEpisodes && totalEpisodes > 0 ? totalEpisodes : null,
    ratingX10: rate > 0 ? Math.round(rate * 10) : null,
    scoreX10: scoreX10FromSubject(subject),
    note: comment || null,
    cover: pickCover(subject.images),
    summary: pickSummary(subject),
    tags: pickTags(subject),
  };
}

// 收藏列表 → 去重后的追番草稿（同一 subject 在多分类里只留第一条）
export function mapCollectionsToAnime(collections: BangumiCollection[]): BangumiAnimeDraft[] {
  const seen = new Set<number>();
  const drafts: BangumiAnimeDraft[] = [];
  for (const collection of collections) {
    const draft = mapCollectionToAnime(collection);
    if (!draft || seen.has(draft.bangumiId)) continue;
    seen.add(draft.bangumiId);
    drafts.push(draft);
  }
  return drafts;
}

// 条目详情 → 只补「元信息」字段，不动用户自己维护的进度和状态
export function mapSubjectToAnime(subject: BangumiSubject): BangumiAnimeDraft | null {
  const title = (subject.name_cn || subject.name || "").trim();
  if (!title || typeof subject.id !== "number") return null;
  const totalEpisodes = subject.eps ?? subject.total_episodes ?? null;
  return {
    bangumiId: subject.id,
    title,
    season: seasonFromDate(subject.date),
    airDate: normalizeAirDate(subject.date),
    status: "planned",
    watched: null,
    total: totalEpisodes && totalEpisodes > 0 ? totalEpisodes : null,
    // ratingX10 存的是「我给的分」，全站均分单独放 scoreX10 只做展示
    ratingX10: null,
    scoreX10: scoreX10FromSubject(subject),
    note: null,
    cover: pickCover(subject.images),
    summary: pickSummary(subject),
    tags: pickTags(subject),
  };
}

export function bangumiSubjectUrl(bangumiId: number) {
  return `https://bgm.tv/subject/${bangumiId}`;
}

// ---------------------------------------------------------------------------
// 写接口（博客 → Bangumi）
// ---------------------------------------------------------------------------

// 本地四种状态 → Bangumi 收藏类型。
// 本地五种状态 → Bangumi 收藏类型，一比一对应。
const COLLECTION_TYPE_BY_STATUS: Record<AnimeStatusValue, BangumiCollectionType> = {
  planned: 1,
  completed: 2,
  watching: 3,
  paused: 4,
  dropped: 5,
};

// 章节收藏类型：0 未收藏 / 1 想看 / 2 看过 / 3 抛弃
const EPISODE_TYPE_WATCHED = 2;
const EPISODE_TYPE_NONE = 0;

export type BangumiCollectionPayload = {
  type?: BangumiCollectionType;
  rate?: number;
  comment?: string;
};

export type BangumiEpisode = {
  id: number;
  ep?: number;
  sort?: number;
  type: number;
};

export type AnimePushSource = {
  bangumiId: number;
  status: AnimeStatusValue;
  ratingX10: number | null;
  note: string | null;
  watched: number | null;
};

export type BangumiPushResult = {
  bangumiId: number;
  collection: BangumiCollectionPayload;
  // 本次对齐到 Bangumi 的已看集数，0 表示没动进度
  episodes: number;
};

// 本地记录 → 收藏修改载荷。
// 评分和感想为 null 时整个字段都不传，避免把 bgm 上已有的内容覆盖成空。
export function mapAnimeToCollectionPayload(anime: Pick<AnimePushSource, "status" | "ratingX10" | "note">): BangumiCollectionPayload {
  const payload: BangumiCollectionPayload = {
    type: COLLECTION_TYPE_BY_STATUS[anime.status] ?? 3,
  };

  if (typeof anime.ratingX10 === "number" && Number.isFinite(anime.ratingX10)) {
    // 本地存 0-100，Bangumi 只收 0-10 整数，0 表示删除评分
    payload.rate = Math.max(0, Math.min(10, Math.round(anime.ratingX10 / 10)));
  }

  if (typeof anime.note === "string") {
    payload.comment = anime.note.trim();
  }

  return payload;
}

function requireToken(token: string | null | undefined): string {
  const trimmed = (token ?? "").trim();
  if (!trimmed) throw new Error("缺少 Bangumi Access Token，请先在站点配置里填写");
  return trimmed;
}

// 新增或修改收藏（不存在则创建）。成功返回 204，无响应体。
export async function updateBangumiCollection(
  subjectId: number,
  payload: BangumiCollectionPayload,
  token: string,
  options: FetchOptions = {},
): Promise<void> {
  const auth = requireToken(token);
  await bangumiFetch<void>(`/v0/users/-/collections/${subjectId}`, {
    ...options,
    method: "POST",
    token: auth,
    body: payload,
  });
}

// 取消收藏（不可逆，删除本地记录前才会调用）。成功返回 204，无响应体。
export async function deleteBangumiCollection(subjectId: number, token: string, options: FetchOptions = {}): Promise<void> {
  const auth = requireToken(token);
  await bangumiFetch<void>(`/v0/users/-/collections/${subjectId}`, {
    ...options,
    method: "DELETE",
    token: auth,
  });
}

// 条目的本篇章节列表。limit 上限 200（不是 1000）。
export async function fetchBangumiEpisodes(
  subjectId: number,
  options: FetchOptions & { limit?: number; offset?: number } = {},
): Promise<{ data: BangumiEpisode[]; total: number }> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 200));
  const offset = Math.max(0, options.offset ?? 0);
  const path = `/v0/episodes?subject_id=${subjectId}&type=0&limit=${limit}&offset=${offset}`;
  const payload = await bangumiFetch<{ data?: BangumiEpisode[]; total?: number }>(path, options);
  return {
    data: Array.isArray(payload.data) ? payload.data : [],
    total: typeof payload.total === "number" ? payload.total : 0,
  };
}

// 一季动画最多几十集，200/页 通常一次拿完；这里留几页兜底。
export async function fetchAllBangumiEpisodes(subjectId: number, options: FetchOptions = {}): Promise<BangumiEpisode[]> {
  const pageSize = 200;
  const collected: BangumiEpisode[] = [];
  for (let page = 0; page < 5; page += 1) {
    const { data, total } = await fetchBangumiEpisodes(subjectId, {
      ...options,
      limit: pageSize,
      offset: collected.length,
    });
    collected.push(...data);
    if (data.length < pageSize) break;
    if (total > 0 && collected.length >= total) break;
  }
  return collected.sort((a, b) => (a.sort ?? a.ep ?? 0) - (b.sort ?? b.ep ?? 0));
}

// 批量修改章节收藏。一次请求可以只带一个 type，所以「前 N 集看过」要拆成
// 「前 N 集 → 2」+「其余 → 0」两次调用。Bangumi 会据此重算条目完成度。
async function patchBangumiEpisodes(
  subjectId: number,
  episodeIds: number[],
  type: number,
  token: string,
): Promise<void> {
  if (episodeIds.length === 0) return;
  await bangumiFetch<void>(`/v0/users/-/collections/${subjectId}/episodes`, {
    method: "PATCH",
    token,
    body: { episode_id: episodeIds, type },
  });
}

// 把本地「看到第几集」镜像到 Bangumi。返回对齐后的集数。
export async function syncBangumiEpisodes(
  subjectId: number,
  watched: number,
  token: string,
  options: FetchOptions = {},
): Promise<number> {
  const auth = requireToken(token);
  const episodes = await fetchAllBangumiEpisodes(subjectId, options);
  if (episodes.length === 0) return 0;

  const target = Math.max(0, Math.min(episodes.length, Math.floor(watched)));
  // 本地进度为 0 时不动 Bangumi：用户可能只是没在博客里记，不该被清空
  if (target === 0) return 0;

  await patchBangumiEpisodes(subjectId, episodes.slice(0, target).map((item) => item.id), EPISODE_TYPE_WATCHED, auth);
  // 本地进度低于 bgm 时把后面的集数退回未看，保证两边一致
  if (target < episodes.length) {
    await patchBangumiEpisodes(subjectId, episodes.slice(target).map((item) => item.id), EPISODE_TYPE_NONE, auth);
  }
  return target;
}

// 推送单条追番：先建/改收藏，再按需要推进度。
// 顺序不能反——章节接口要求条目已经在收藏里，否则 400。
export async function pushAnimeToBangumi(anime: AnimePushSource, token: string): Promise<BangumiPushResult> {
  const auth = requireToken(token);
  if (typeof anime.bangumiId !== "number" || anime.bangumiId <= 0) {
    throw new Error("该番剧没有关联 Bangumi 条目，无法推送");
  }

  const collection = mapAnimeToCollectionPayload(anime);
  await updateBangumiCollection(anime.bangumiId, collection, auth);

  const episodes =
    typeof anime.watched === "number" && anime.watched >= 0
      ? await syncBangumiEpisodes(anime.bangumiId, anime.watched, auth)
      : 0;

  return { bangumiId: anime.bangumiId, collection, episodes };
}
