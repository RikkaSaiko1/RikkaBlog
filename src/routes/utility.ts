import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { siteSettings } from "../db/schema";
import type { Bindings } from "../types";
import { getSiteConfig } from "./siteConfig";

type Variables = {
  db: DrizzleD1Database<typeof schema>;
};

// 外部服务失败写入 Worker 控制台；相同问题做窗口去重，避免持续故障刷屏。
const UTILITY_LOG_WINDOW_MS = 6 * 60 * 60 * 1000;
const UTILITY_LOG_WINDOW_LIMIT = 200;
const utilityLogWindow = new Map<string, { until: number; suppressed: number }>();

/**
 * 调度一个不阻塞响应的后台任务。
 * 有 ExecutionContext（workerd 的 fetch handler）时用 waitUntil 续命，
 * 任务能跑完；没有时（单元测试、非 fetch 流程）退化为即启的 Promise，
 * 并且绝不因为拿不到 ExecutionContext 而抛错——否则会把一次
 * 本来能成功的响应拖成 500/502。
 */
function scheduleBackground(c: Context, task: () => Promise<unknown>) {
  try {
    const executionCtx = c.executionCtx;
    if (executionCtx && typeof executionCtx.waitUntil === "function") {
      executionCtx.waitUntil(task());
      return;
    }
  } catch {
    // 读 c.executionCtx 本身就可能抛（Hono 在没有 ExecutionContext 时会 throw）
  }
  void task();
}

function logUtilityFailure(
  feature: string,
  detail: string,
  options: { signature?: string; appendSuppressedSuffix?: boolean } = {},
) {
  const signature = options.signature ?? `${feature}:${detail}`;
  const now = Date.now();
  const entry = utilityLogWindow.get(signature);
  if (entry && entry.until > now) {
    entry.suppressed += 1;
    return;
  }
  if (utilityLogWindow.size >= UTILITY_LOG_WINDOW_LIMIT) {
    // 只清理已过期的窗口项；清完仍满就淘汰最旧一个，避免这张内存表无限增长
    for (const [key, value] of utilityLogWindow) if (value.until <= now) utilityLogWindow.delete(key);
    if (utilityLogWindow.size >= UTILITY_LOG_WINDOW_LIMIT) {
      utilityLogWindow.delete(utilityLogWindow.keys().next().value as string);
    }
  }
  utilityLogWindow.set(signature, { until: now + UTILITY_LOG_WINDOW_MS, suppressed: 0 });
  const merged = entry && entry.suppressed > 0 && options.appendSuppressedSuffix !== false
    ? `${detail}（同一问题 6 小时内另有 ${entry.suppressed} 次，已合并）`
    : detail;

  console.warn(`[${feature}] ${merged}`);
}

// Cloudflare 节点信息。判断「网易云按区域限制」最关键的一条线索就是出口落在哪个机房，
// 日志里只有「无可用直链」而不知道节点，等于让人凭空的猜。
// 导出：后台歌单诊断（/admin/music/playlist-diagnose）也要带节点信息，否则只知道被限制、
// 不知道是哪个机房在限制，报障时说不清。
export function cfNode(c: Context): string {
  const cf = (c.req.raw as { cf?: { colo?: string; country?: string } }).cf;
  if (!cf) return "";
  const parts = [cf.colo, cf.country].filter(Boolean);
  return parts.length > 0 ? `[节点 ${parts.join("/")}]` : "";
}

/** 只取节点名（不带方括号包装），给需要单独展示机房的诊断类接口用 */
export function cfNodeName(c: Context): string | null {
  const cf = (c.req.raw as { cf?: { colo?: string; country?: string } }).cf;
  const parts = [cf?.colo, cf?.country].filter(Boolean);
  return parts.length > 0 ? parts.join("/") : null;
}

const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

// 天气查询内存缓存：公开接口直通和风天气会消耗配额，同一城市 5 分钟内复用结果。
// 定位解析（location → 城市）与天气数据（城市 id → 天气）分开缓存：
// 跟随访客位置时每个访客的经纬度都不同，按城市 id 复用才不会被冲爆。
//
// 两层的寿命必须分开算：城市 id 对同一个坐标几乎永久不变，按天缓存能把
// 「每个访客一次 geoapi 反查」压成「每个坐标一天一次」；天气数据本身 5 分钟
// 就该过期，否则卡片上挂的是半小时前的天气。以前两层共用一个 5 分钟 TTL，
// 结果是每个新访客都要打一次 geoapi，天气再命中一次 devapi。
const WEATHER_CACHE_TTL_MS = 5 * 60 * 1000;
// 过期后的宽限期：这段时间内直接返回旧数据，同时在后台刷新。没有它的话，
// 保鲜期整点上会有大量并发请求一起穿透到和风（惊群），而天气晚几分钟不会更准。
const WEATHER_STALE_MS = 60 * 60 * 1000;
// 后台刷新也失败时的退避窗口：上游持续报错时不要让每个请求都再去撞一次
const WEATHER_RETRY_MS = 30 * 1000;
const WEATHER_CACHE_LIMIT = 200;
const CITY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CITY_CACHE_LIMIT = 500;
const WEATHER_FETCH_TIMEOUT_MS = 10_000;
const weatherCache = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();
const cityCache = new Map<string, { id: string; name: string; expiresAt: number }>();

// 缓存只能挡住「重复的坐标」，挡不住「换着坐标刷」的脚本，所以再加一层 IP 限流。
// 一分钟 30 次对真人远远够用（卡片本身 5 分钟才重取一次），但足以让脚本把配额打光。
const WEATHER_RATE_WINDOW_MS = 60 * 1000;
const WEATHER_RATE_MAX_PER_WINDOW = 30;
const weatherHits = new Map<string, { count: number; resetAt: number }>();

// 测试用：清空进程内天气/城市缓存与限流计数，避免用例间互相污染（见 weather.test.ts）
export function __resetWeatherCaches() {
  weatherCache.clear();
  cityCache.clear();
  weatherHits.clear();
}
// 测试用：清理控制台日志的合并窗口，避免用例间相互影响
export function __resetUtilityLogWindow() {
  utilityLogWindow.clear();
}

function cacheSet<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.set(key, value);
  // 只保留最近 limit 条，避免长期驻留内存。
  // 两层的 limit 必须分别传：以前 weatherCache 和 cityCache 共用 50，
  // 天气数据一满就会把「坐标 → 城市」的映射挤掉，于是每个访客又要打一次 geoapi。
  if (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEATHER_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// /weather 的 IP 限流：模式与歌单诊断一致（固定窗口 + 过期清理 + 硬淘汰）。
// 为什么还需要它：缓存只能挡住「同一个坐标反复请求」，挡不住换着坐标刷的脚本，
// 而那正是会把和风配额打光的场景——每个新坐标都会打一次 geoapi。
function weatherAllowed(ip: string): boolean {
  const now = Date.now();
  const entry = weatherHits.get(ip);
  if (!entry || entry.resetAt <= now) {
    weatherHits.set(ip, { count: 1, resetAt: now + WEATHER_RATE_WINDOW_MS });
    if (weatherHits.size > 1000) {
      for (const [key, value] of weatherHits) if (value.resetAt <= now) weatherHits.delete(key);
      if (weatherHits.size > 1000) weatherHits.delete(weatherHits.keys().next().value as string);
    }
    return true;
  }
  if (entry.count >= WEATHER_RATE_MAX_PER_WINDOW) return false;
  entry.count += 1;
  return true;
}

app.get("/weather", async (c) => {
  // 限流要放在所有上游调用之前：被限的请求不应该再消耗和风配额
  const ip = c.req.header("CF-Connecting-IP") ?? c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  if (!weatherAllowed(ip)) {
    return c.json({ code: 429, message: "天气请求过于频繁，请稍后再试" }, 429);
  }

  // 密钥优先取后台配置（D1），没有则回退到服务端环境变量
  const config = await getSiteConfig(c.get("db"));
  const db = c.get("db");

  // 定位优先级：显式 query > 访客 IP（跟随访客时）> 后台固定城市。
  let location = c.req.query("location") || c.req.query("city");
  // 这份天气最终是按什么定位算出来的，回传给前端好让它如实标注来源
  let source: "ip" | "fixed" = location ? "fixed" : "ip";
  if (!location && config.weatherConfig.followVisitor) {
    // Cloudflare 已按访客 IP 附上地理信息；只取城市级位置，不把访客 IP 发送给天气服务。
    const cf = c.req.raw.cf;
    const parseCoordinate = (value: unknown) => {
      if (typeof value === "number") return value;
      return typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
    };
    const lat = parseCoordinate(cf?.latitude);
    const lon = parseCoordinate(cf?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      // 截断到 2 位小数，降低精度并让同城访客归并到同一个缓存键
      location = `${lon.toFixed(2)},${lat.toFixed(2)}`;
    } else {
      // 部分请求只有城市字段，没有坐标
      location = typeof cf?.city === "string" ? cf.city.trim() : "";
    }
    if (!location) {
      return c.json({ code: 503, message: "当前环境无法识别访客 IP 所在城市，请稍后再试或使用固定城市" }, 503);
    }
  } else if (!location) {
    location = config.weatherConfig.location.trim();
    source = "fixed";
  }
  if (!location) return c.json({ code: 400, message: "location 不能为空" }, 400);

  const key = config.weatherConfig.apiKey.trim() || c.env.QWEATHER_KEY;
  if (!key) return c.json({ code: 503, message: "天气密钥未配置" }, 503);

  try {
    // 先解析城市（结果按解析出的 id 复用，定位与天气各缓存一层）
    let city = cityCache.get(location);
    if (city && city.expiresAt <= Date.now()) city = undefined;
    if (!city) {
      const lookup = await fetchWithTimeout(
        `https://geoapi.qweather.com/v2/city/lookup?location=${encodeURIComponent(location)}&key=${key}`,
      );
      if (!lookup.ok) {
        logUtilityFailure("天气查询", `城市查询失败：HTTP ${lookup.status}（location=${location}）`);
        return c.json({ code: lookup.status, message: "城市查询失败" }, 502);
      }
      const lookupData = (await lookup.json()) as { location?: Array<{ id: string; name: string }> };
      const found = lookupData.location?.[0];
      if (!found) {
        logUtilityFailure("天气查询", `城市不存在（location=${location}）`);
        return c.json({ code: 404, message: "城市不存在" }, 404);
      }
      city = { id: found.id, name: found.name, expiresAt: Date.now() + CITY_CACHE_TTL_MS };
      // 城市映射按天缓存：同一坐标（含同一访客的重复访问）一天只反查一次
      cacheSet(cityCache, location, city, CITY_CACHE_LIMIT);
    }

    // 缓存键用城市 id，而不是原始 location：跟随访客位置时经纬度千差万别，
    // 只有按城市复用，5 分钟内的天气结果才真正命中。
    const cached = weatherCache.get(city.id);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return c.json({ ...cached.data, source });
    }

    // 过期但在宽限期内：先把旧数据给出去，同时后台刷新。既不让访客看到报错，
    // 也不让整个冷却期内的请求一起打到和风。
    if (cached && now - cached.expiresAt < WEATHER_STALE_MS) {
      const refreshing = (cached as { refreshing?: number }).refreshing;
      if (!refreshing || now - refreshing > WEATHER_RETRY_MS) {
        (cached as { refreshing?: number }).refreshing = now;
        // 生产环境由 workerd 保证 waitUntil 的续命；没有 ExecutionContext 时
        // （例如单元测试、或被非 fetch 流程直接调用）就退化为不等待的后台任务，
        // 绝不能因为它抛错把一次本来能成功的请求拖成 502。
        scheduleBackground(c, () => refreshWeather(city, key));
      }
      return c.json({ ...cached.data, source });
    }

    // 没有可用缓存（或已超过宽限期）：同步取一次，失败则如实报错
    const weather = await fetchWithTimeout(`https://devapi.qweather.com/v7/weather/now?location=${city.id}&key=${key}`);
    if (!weather.ok) {
      logUtilityFailure("天气查询", `天气数据查询失败：HTTP ${weather.status}（${city.name}）`);
      return c.json({ code: weather.status, message: "天气查询失败" }, 502);
    }
    // 带上和风反查到的真实城市名，前台据此显示，避免只能显示配置里写死的城市
    const weatherData = { ...((await weather.json()) as Record<string, unknown>), locationName: city.name, source };
    cacheSet(weatherCache, city.id, { data: weatherData, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS }, WEATHER_CACHE_LIMIT);
    return c.json(weatherData);
  } catch (error) {
    logUtilityFailure("天气查询", `天气请求异常：${error instanceof Error ? error.message : String(error)}`);
    return c.json({ code: 502, message: "天气请求失败" }, 502);
  }
});

/**
 * 后台刷新天气：把最新结果写进缓存，失败只写 Worker 控制台、不打扰已经拿到旧数据的访客。
 * 它刻意不返回任何东西给访客——职责就是把缓存补新。
 */
async function refreshWeather(
  city: { id: string; name: string },
  key: string,
) {
  try {
    const weather = await fetchWithTimeout(`https://devapi.qweather.com/v7/weather/now?location=${city.id}&key=${key}`);
    if (!weather.ok) {
      logUtilityFailure("天气查询", `后台刷新天气失败：HTTP ${weather.status}（${city.name}）`);
      return;
    }
    const fresh = { ...((await weather.json()) as Record<string, unknown>), locationName: city.name };
    const entry = weatherCache.get(city.id);
    // 只把数据换成新的并延后过期时间，访客这一次拿到的旧数据已经不受影响
    if (entry) {
      entry.data = fresh;
      entry.expiresAt = Date.now() + WEATHER_CACHE_TTL_MS;
    } else {
      cacheSet(weatherCache, city.id, { data: fresh, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS }, WEATHER_CACHE_LIMIT);
    }
  } catch (error) {
    logUtilityFailure("天气查询", `后台刷新天气异常：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ===== 网易云音乐歌单：歌单 id → 曲目列表 + 可直接播放的音频直链 =====
// 前台播放器只认「id」，所以这里统一把 id 换成直链，避免前端依赖第三方域名的签名参数。
const NETEASE_PLAYLIST_LIMIT = 200;
const NETEASE_CACHE_TTL_MS = 10 * 60 * 1000;
const NETEASE_REFRESH_COOLDOWN_MS = 60 * 1000;

type NeteaseTrack = {
  id: number;
  name: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  url: string;
};

function neteaseFetch(url: string) {
  // 网易云对缺失 UA 的请求会返回错误页，必须带上浏览器 UA；
  // 第三方可能挂起，统一加超时避免拖住 Worker（音乐接口属可降级能力，超时即视为失败）
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  return fetch(url, {
    signal: controller.signal,
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      Referer: "https://music.163.com/",
    },
  }).finally(() => clearTimeout(timer));
}

// 诊断逻辑逐阶段重取时复用同一个带 UA/超时/Referer 的请求器，避免结果与真实取数路径不一致
async function fetchNeteaseJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await neteaseFetch(url);
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

// 网易云对数据中心 IP（如 Cloudflare Workers）会做风控，直接返回 code=-462 之类。
// 同一份歌单数据在多个域名/接口版本上都能取到，逐个尝试换一条路，显著降低 CF 部署下的失败率。
const NETEASE_PLAYLIST_DETAIL_PATHS = [
  "/api/v1/playlist/detail",
  "/api/v6/playlist/detail",
  "/api/v2/playlist/detail",
  "/api/v3/playlist/detail",
];

async function fetchNeteasePlaylistDetail(id: string): Promise<Record<string, unknown> | null> {
  let last: Record<string, unknown> | null = null;
  for (const host of ["https://music.163.com", "https://interface.music.163.com", "https://interface3.music.163.com"]) {
    for (const path of NETEASE_PLAYLIST_DETAIL_PATHS) {
      const detail = await fetchNeteaseJson(`${host}${path}?id=${id}`);
      if (!detail) continue;
      if (detail.code === 200 && detail.playlist) return detail;
      last = detail;
    }
  }
  return last;
}

// ===== 歌单共享缓存 =====
// D1 是跨 Worker、跨访客的共享缓存；直链失效时播放器请求强制刷新，刷新结果会立即写回 D1。
const NETEASE_CACHE_KEY = "neteasePlaylistCache";
// 直链可能失效，因此正常缓存短一些；上游不可用时旧数据只作为 7 天内的兜底。
const NETEASE_FALLBACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type NeteaseFallbackEntry = {
  data: Record<string, unknown>;
  expiresAt: number;
  freshUntil?: number;
  lastForcedRefreshAt?: number;
};

async function loadNeteaseFallback(db: DrizzleD1Database<typeof schema>, id: string): Promise<NeteaseFallbackEntry | null> {
  const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, NETEASE_CACHE_KEY)).get();
  if (!rows) return null;
  try {
    const parsed = JSON.parse(rows.value) as Record<string, NeteaseFallbackEntry>;
    const entry = parsed[id];
    if (!entry || entry.expiresAt <= Date.now() || !entry.data) return null;
    return entry;
  } catch {
    // 损坏的缓存只影响复用能力，后续仍可重新从网易云获取并覆盖。
    return null;
  }
}

async function saveNeteaseFallback(
  db: DrizzleD1Database<typeof schema>,
  id: string,
  data: Record<string, unknown>,
  forceRefresh: boolean,
) {
  const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, NETEASE_CACHE_KEY)).get();
  let parsed: Record<string, NeteaseFallbackEntry> = {};
  if (rows) {
    try {
      parsed = JSON.parse(rows.value) as Record<string, NeteaseFallbackEntry>;
    } catch {
      parsed = {};
    }
  }
  // 只保留最近 8 个歌单，避免这张 KV 表无限增长
  const now = Date.now();
  for (const key of Object.keys(parsed)) {
    if (parsed[key] && parsed[key].expiresAt <= now) delete parsed[key];
  }
  const hasPlayableTracks = Array.isArray(data.tracks) && data.tracks.length > 0;
  parsed[id] = {
    data,
    expiresAt: now + (hasPlayableTracks ? NETEASE_FALLBACK_TTL_MS : NETEASE_CACHE_TTL_MS),
    freshUntil: now + NETEASE_CACHE_TTL_MS,
    lastForcedRefreshAt: forceRefresh ? now : parsed[id]?.lastForcedRefreshAt,
  };
  const keys = Object.keys(parsed).sort((a, b) => (parsed[b]?.expiresAt ?? 0) - (parsed[a]?.expiresAt ?? 0));
  for (const key of keys.slice(8)) delete parsed[key];

  await db
    .insert(siteSettings)
    .values({ key: NETEASE_CACHE_KEY, value: JSON.stringify(parsed) })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value: JSON.stringify(parsed) } });
}

async function markNeteaseRefreshAttempt(db: DrizzleD1Database<typeof schema>, id: string) {
  const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, NETEASE_CACHE_KEY)).get();
  if (!rows) return;
  let parsed: Record<string, NeteaseFallbackEntry>;
  try {
    parsed = JSON.parse(rows.value) as Record<string, NeteaseFallbackEntry>;
  } catch {
    return;
  }
  const entry = parsed[id];
  if (!entry) return;
  parsed[id] = { ...entry, lastForcedRefreshAt: Date.now() };
  await db
    .insert(siteSettings)
    .values({ key: NETEASE_CACHE_KEY, value: JSON.stringify(parsed) })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value: JSON.stringify(parsed) } });
}

app.get("/music/playlist", async (c) => {
  const id = (c.req.query("id") || "").trim();
  if (!/^\d{1,12}$/.test(id)) return c.json({ code: 400, message: "歌单 id 无效" }, 400);

  const forceRefresh = c.req.query("refresh") === "1";
  const db = c.get("db");
  const cached = await loadNeteaseFallback(db, id);
  const now = Date.now();
  if (!forceRefresh && cached && (cached.freshUntil ?? 0) > now) {
    return c.json(cached.data);
  }
  if (forceRefresh && cached && (cached.lastForcedRefreshAt ?? 0) + NETEASE_REFRESH_COOLDOWN_MS > now) {
    return c.json(cached.data);
  }

  const detail = await fetchNeteasePlaylistDetail(id);
  const playlist = (detail as { playlist?: { name?: string; trackIds?: Array<{ id: number }> } } | null)?.playlist;
  const trackIds = (playlist?.trackIds || []).slice(0, NETEASE_PLAYLIST_LIMIT);
  if (!playlist || trackIds.length === 0) {
    // -462 是网易云对数据中心 IP 的风控码（Cloudflare Workers 常见），跟代码无关；
    // 这里把数字码翻译成人能看懂的文案，避免后台日志只会显示一个 -462
    const rawCode = detail && typeof detail.code === "number" ? detail.code : null;
    const reason = !detail
      ? "全部端点无响应"
      : rawCode !== null && rawCode !== 200
        ? rawCode === -462 || rawCode === -460 || rawCode === -443 || rawCode === -400
          ? `网易云风控拦截（code=${rawCode}，Cloudflare 出口 IP 常见）`
          : `返回 code=${rawCode}`
        : "曲目为空";
    const node = cfNode(c);
    logUtilityFailure("网易云歌单", `歌单 ${id} 获取失败：${reason}${node}`, { appendSuppressedSuffix: false });
    // 实时接口全挂了：有未过期的共享缓存就先吐旧数据，让播放器至少还有歌可放
    if (cached) {
      if (forceRefresh) await markNeteaseRefreshAttempt(db, id);
      return c.json({ ...cached.data, degraded: true, degradedReason: reason });
    }
    return c.json({ code: 404, message: "歌单不存在、不可访问或曲目为空" }, 404);
  }

  // 曲目元数据按批取全（接口单次上限约 50 个 id，用 c=[{"id":"x"},...] 的对象数组）
  const metaById = new Map<number, { name: string; artist: string; album: string; cover: string; duration: number }>();
  for (let start = 0; start < trackIds.length; start += 50) {
    const batch = trackIds
      .slice(start, start + 50)
      .map((track) => `{"id":"${track.id}"}`)
      .join(",");
    const songs = await fetchNeteaseJson(
      `https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(`[${batch}]`)}`,
    );
    const list = (songs as { songs?: Array<Record<string, unknown>> } | null)?.songs || [];
    for (const song of list) {
      const artists = Array.isArray(song.ar) ? (song.ar as Array<{ name?: string }>) : [];
      const album = (song.al || {}) as { name?: string; picUrl?: string };
      metaById.set(Number(song.id), {
        name: String(song.name || ""),
        artist:
          artists
            .map((item) => item.name || "")
            .filter(Boolean)
            .join(" / ") || "未知艺术家",
        album: album.name || "",
        cover: album.picUrl || "",
        duration: Math.round(Number(song.dt || 0) / 1000),
      });
    }
  }

  // 直链接口可能对单曲失败，拿不到 url 的曲目直接跳过，不让整张歌单失败
  const urlById = new Map<number, string>();
  // 统计直链接口的拒绝原因：网易云对数据中心 IP（Cloudflare Workers 出口）最常见的是
  // 按 IP 所在区域做版权限制，返回 code=404 + url=null，fee=0 说明不是 VIP。
  // 把计数带出去，才能在 tracks 为空时告诉用户到底是「整张都没版权」还是「个别歌不行」。
  const deniedByCode = new Map<number, number>();
  for (let start = 0; start < trackIds.length; start += 50) {
    const ids = trackIds
      .slice(start, start + 50)
      .map((track) => `"${track.id}"`)
      .join(",");
    const urls = await fetchNeteaseJson(
      `https://interface.music.163.com/api/song/enhance/player/url/v1?ids=${encodeURIComponent(`[${ids}]`)}&level=standard&encodeType=mp3`,
    );
    const list = (urls as { data?: Array<{ id: number; url?: string | null; code?: number }> } | null)?.data || [];
    for (const item of list) {
      if (item.url) urlById.set(Number(item.id), String(item.url).replace(/^http:/, "https:"));
      else deniedByCode.set(Number(item.code ?? 0), (deniedByCode.get(Number(item.code ?? 0)) ?? 0) + 1);
    }
  }

  const tracks: NeteaseTrack[] = [];
  for (const { id: songId } of trackIds) {
    const meta = metaById.get(songId);
    const url = urlById.get(songId);
    if (!meta || !url) continue;
    tracks.push({ id: songId, ...meta, url });
  }

  const payload: {
    id: string;
    name: string;
    trackCount: number;
    tracks: NeteaseTrack[];
    unavailable?: {
      reason: "region" | "unknown";
      message: string;
      denied: Record<string, number>;
    };
  } = {
    id,
    name: String(playlist?.name || "网易云歌单"),
    trackCount: trackIds.length,
    tracks,
  };

  // 一首都没取到直链（元数据明明是好的）→ 几乎总是出口 IP 的区域版权限制，不是歌单不存在。
  // 以前这里只回一个空 tracks，前端看起来跟接口挂了没区别，用户无从判断。
  // 现在带上 unavailable 字段，让播放器说清楚"是版权问题，换个歌单就好"。
  //
  // 注意 tracks.length === 0 只是「全都放不了」的极端情况。线上见过更隐蔽的一种：
  // 76 首里 7 首有直链，接口如实返回 7 首，前端就正常显示成一个"7 首的小歌单"——
  // 用户看不出歌单本该有 76 首，也看不到区域限制的存在，等于静默降级。
  // 所以只要被拒的比例过半，就一律带上 unavailable（denied 里带完整分布），
  // reason 仍是 region；前端据此提示，但不影响已有曲目播放。
  const deniedTotal = [...deniedByCode.values()].reduce((sum, count) => sum + count, 0);
  const blockedByRegion = (deniedByCode.get(404) ?? 0) >= deniedTotal / 2;
  const mostlyUnavailable = tracks.length === 0 ? trackIds.length > 0 : deniedTotal > tracks.length;
  if (mostlyUnavailable) {
    payload.unavailable = {
      reason: blockedByRegion ? "region" : "unknown",
      // 前端直接展示这句，别再让用户猜。注意「均」只在真的 0 首时成立，
      // 部分可用（如线上 76 中 7）时要说清还剩几首能听，否则用户以为整张歌单都废了。
      message: blockedByRegion
        ? tracks.length > 0
          ? `歌单共 ${trackIds.length} 首，其中 ${tracks.length} 首可播放，其余受网易云区域版权限制（当前服务区域无版权），完整曲目需切换到有版权区域`
          : `歌单共 ${trackIds.length} 首，在当前服务区域均无播放版权（网易云对数据中心 IP 按区域限制），请更换歌单`
        : `歌单共 ${trackIds.length} 首，均未取得可用播放直链（可能为 VIP 或版权受限曲目）`,
      denied: Object.fromEntries(deniedByCode),
    };
    // Cloudflare 出口区域信息便于通过 Worker 控制台排查版权限制。
    logUtilityFailure(
      "网易云歌单",
      `歌单 ${id}（${playlist?.name || "未命名"}）共 ${trackIds.length} 首，可用 ${tracks.length} 首，拒绝码分布 ${JSON.stringify(
        payload.unavailable.denied,
      )}${blockedByRegion ? "（区域版权限制）" : ""}${cfNode(c)}`,
      { signature: `netease-playlist:${id}` },
    );
  }

  await saveNeteaseFallback(db, id, payload, forceRefresh);
  return c.json(payload);
});

// ===== 歌单获取诊断 =====
// 「歌单取不到歌」在 CF 出口下几乎都是网易云按 IP 的区域限制，但只看到
// trackCount=76 而 tracks 只有 7，无法判断是歌单详情失败、元数据缺、还是直链被拒。
// 这个端点按阶段重跑一遍并回报每步的真实数量与拒绝码分布，只读、不写缓存、不写兜底。
//
// 它一次请求会向网易云发 4+ 个外呼，公开出去就是个放大器，所以按 IP 限流：
// 同一 IP 10 分钟内最多 3 次，超出直接返回 429。
const DIAG_WINDOW_MS = 10 * 60 * 1000;
const DIAG_MAX_PER_WINDOW = 3;
const diagHits = new Map<string, { count: number; resetAt: number }>();

function diagAllowed(ip: string): boolean {
  const now = Date.now();
  const entry = diagHits.get(ip);
  if (!entry || entry.resetAt <= now) {
    diagHits.set(ip, { count: 1, resetAt: now + DIAG_WINDOW_MS });
    if (diagHits.size > 1000) {
      for (const [key, value] of diagHits) if (value.resetAt <= now) diagHits.delete(key);
      if (diagHits.size > 1000) diagHits.delete(diagHits.keys().next().value as string);
    }
    return true;
  }
  if (entry.count >= DIAG_MAX_PER_WINDOW) return false;
  entry.count += 1;
  return true;
}

/**
 * 网易云歌单诊断：按阶段重跑一遍取数流程并回报每步的真实数量与拒绝码分布。
 *
 * 只读：不写内存缓存、不写兜底、不写日志（否则点一次「检测歌单」就在后台日志里
 * 多一条失败记录，反而把真问题冲掉）。调用方决定是否落日志。
 *
 * 后台诊断（/admin/music/playlist-diagnose）复用同一份逻辑，保证诊断结论与真实取数一致；
 * 公开诊断端点则额外按 IP 限流，因为它一次请求会向网易云发 4+ 个外呼。
 */
export async function diagnoseNeteasePlaylist(id: string): Promise<Record<string, unknown>> {
  const outboundIp = await fetch("https://api.ipify.org?format=json")
    .then((r) => (r.ok ? (r.json() as Promise<{ ip?: string }>) : null))
    .then((j) => j?.ip ?? null)
    .catch(() => null);

  const detail = await fetchNeteasePlaylistDetail(id);
  const detailCode = detail && typeof detail.code === "number" ? detail.code : null;

  // 记录「此诊断点」的机器指纹，便于站长只靠后台日志看见请求在 CF 哪个节点出去了。
  // 注意：这里不影响返回结果；只是为了给你“实时反馈”。
  // appendSuppressedSuffix=false：诊断阶段应返回原文，不要“已合并/抑制”造成信息缺失。
  const playlist = (detail as { playlist?: { name?: string; trackIds?: Array<{ id: number }> } } | null)?.playlist;
  const trackIds = (playlist?.trackIds || []).slice(0, NETEASE_PLAYLIST_LIMIT);

  const stages: Array<Record<string, unknown>> = [];
  const metaById = new Set<number>();
  for (let start = 0; start < trackIds.length; start += 50) {
    const batch = trackIds
      .slice(start, start + 50)
      .map((track) => `{"id":"${track.id}"}`)
      .join(",");
    const songs = await fetchNeteaseJson(`https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(`[${batch}]`)}`);
    const list = (songs as { songs?: Array<Record<string, unknown>> } | null)?.songs || [];
    for (const song of list) metaById.add(Number(song.id));
    stages.push({ stage: "song/detail", offset: start, returned: list.length });
  }

  const deniedByCode: Record<string, number> = {};
  let urlCount = 0;
  for (let start = 0; start < trackIds.length; start += 50) {
    const ids = trackIds
      .slice(start, start + 50)
      .map((track) => `"${track.id}"`)
      .join(",");
    const urls = await fetchNeteaseJson(
      `https://interface.music.163.com/api/song/enhance/player/url/v1?ids=${encodeURIComponent(`[${ids}]`)}&level=standard&encodeType=mp3`,
    );
    const list = (urls as { data?: Array<{ id: number; url?: string | null; code?: number }> } | null)?.data || [];
    let ok = 0;
    for (const item of list) {
      if (item.url) {
        ok += 1;
        urlCount += 1;
      } else {
        const code = String(item.code ?? 0);
        deniedByCode[code] = (deniedByCode[code] ?? 0) + 1;
      }
    }
    stages.push({ stage: "player/url", offset: start, returned: list.length, withUrl: ok });
  }

  return {
    id,
    outboundIp,
    playlistName: playlist?.name ?? null,
    detailCode,
    trackIds: trackIds.length,
    metaCount: metaById.size,
    urlCount,
    deniedByCode,
    stages,
    verdict:
      !detail || detailCode !== 200
        ? "歌单详情阶段就失败了（风控/网络），问题不在直链"
        : urlCount === 0
          ? "详情与元数据正常，全部直链被拒 → 出口 IP 区域版权限制"
          : `详情正常，${trackIds.length} 首里 ${urlCount} 首有直链，其余被拒（${JSON.stringify(deniedByCode)}）`,
  };
}

app.get("/music/playlist/diagnose", async (c) => {
  const ip = c.req.header("CF-Connecting-IP") ?? c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  if (!diagAllowed(ip)) return c.json({ code: 429, message: "诊断接口调用过于频繁，请稍后再试" }, 429);

  const id = (c.req.query("id") || "").trim();
  if (!/^\d{1,12}$/.test(id)) return c.json({ code: 400, message: "歌单 id 无效" }, 400);

  return c.json(await diagnoseNeteasePlaylist(id));
});

export default app;
