import { OpenAPIHono } from "@hono/zod-openapi";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { siteSettings } from "../db/schema";
import type { Bindings } from "../types";
import { getSiteConfig } from "./siteConfig";
import { recordAudit } from "../services/audit";

type Variables = {
  db: DrizzleD1Database<typeof schema>;
};

// 外部服务（天气 / 网易云歌单）失败时写一条后台日志，便于排查「为什么取不到数据」。
// 成功不记：这些是公开只读、高频调用的接口，只记失败可避免日志表被正常流量淹没。
//
// 但「失败」通常是持续状态而不是一次性事件：内存缓存每 10 分钟过期一次，
// 每次真实取数又会走同一条失败分支。线上实测 5 小时里同一条「区域版权限制」
// 写了 20 条，而后台日志控制台只加载最近 200 条——重复噪声会把真正的后台操作挤出屏幕。
// 因此同一签名 6 小时内只落一条，被压掉的次数累计到下一次真正写入的那条里，
// 既不丢「一直在失败」这个信息，也不刷爆表。
const UTILITY_LOG_WINDOW_MS = 6 * 60 * 60 * 1000;
const UTILITY_LOG_WINDOW_LIMIT = 200;
const utilityLogWindow = new Map<string, { until: number; suppressed: number }>();

function logUtilityFailure(
  db: DrizzleD1Database<typeof schema>,
  c: Parameters<typeof recordAudit>[1],
  feature: string,
  detail: string,
  options: { targetType?: string; signature?: string; appendSuppressedSuffix?: boolean } = {},
) {
  const signature = options.signature ?? `${feature}:${detail}`;
  const now = Date.now();
  const entry = utilityLogWindow.get(signature);
  if (entry && entry.until > now) {
    entry.suppressed += 1;
    // 同一进程内的合并计数，不写库、不阻塞主流程
    return Promise.resolve();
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

  return recordAudit(db, c, {
    module: "utility",
    action: "error",
    actorName: "系统",
    targetName: feature,
    targetType: options.targetType ?? "utility",
    detail: merged,
  });
}

// Cloudflare 节点信息。判断「网易云按区域限制」最关键的一条线索就是出口落在哪个机房，
// 日志里只有「无可用直链」而不知道节点，等于让人凭空的猜。
// 导出：后台歌单诊断（/admin/music/playlist-diagnose）也要带节点信息，否则只知道被限制、
// 不知道是哪个机房在限制，报障时说不清。
export function cfNode(c: Parameters<typeof recordAudit>[1]): string {
  const cf = (c.req.raw as { cf?: { colo?: string; country?: string } }).cf;
  if (!cf) return "";
  const parts = [cf.colo, cf.country].filter(Boolean);
  return parts.length > 0 ? `[节点 ${parts.join("/")}]` : "";
}

/** 只取节点名（不带方括号包装），给需要单独展示机房的诊断类接口用 */
export function cfNodeName(c: Parameters<typeof recordAudit>[1]): string | null {
  const cf = (c.req.raw as { cf?: { colo?: string; country?: string } }).cf;
  const parts = [cf?.colo, cf?.country].filter(Boolean);
  return parts.length > 0 ? parts.join("/") : null;
}

const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

// 天气查询内存缓存：公开接口直通和风天气会消耗配额，同一城市 5 分钟内复用结果。
// 定位解析（location → 城市）与天气数据（城市 id → 天气）分开缓存：
// 跟随访客位置时每个访客的经纬度都不同，按城市 id 复用才不会被冲爆。
const WEATHER_CACHE_TTL_MS = 5 * 60 * 1000;
const WEATHER_CACHE_LIMIT = 50;
const WEATHER_FETCH_TIMEOUT_MS = 10_000;
const weatherCache = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();
const cityCache = new Map<string, { id: string; name: string; expiresAt: number }>();

// 测试用：清空进程内天气/城市缓存，避免用例间互相污染（见 weather.test.ts）
export function __resetWeatherCaches() {
  weatherCache.clear();
  cityCache.clear();
}
// 测试用：歌单缓存同样是模块级单例，网易云相关用例需要独立干净的状态，
// 否则前一个用例写入的 id 会让后面的用例直接命中缓存、测不到真实分支
export function __resetNeteaseCaches() {
  neteaseCache.clear();
}
// 测试用：日志合并窗口也是模块级单例，不清会让「同一问题只写一条」的断言互相污染
export function __resetUtilityLogWindow() {
  utilityLogWindow.clear();
}

function cacheSet<T>(cache: Map<string, T>, key: string, value: T) {
  cache.set(key, value);
  // 只保留最近 50 条，避免长期驻留内存
  if (cache.size > WEATHER_CACHE_LIMIT) {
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

app.get("/weather", async (c) => {
  // 密钥优先取后台配置（D1），没有则回退到服务端环境变量
  const config = await getSiteConfig(c.get("db"));
  const db = c.get("db");

  // 定位优先级：显式 query > 后台填写的城市 > 访客 IP 经纬度（后台开启跟随时才用）
  // 后台填了城市就一律以它为准：站长明确指定过位置，不该被访客 IP 盖掉。
  let location = c.req.query("location") || c.req.query("city");
  // 这份天气最终是按什么定位算出来的，回传给前端好让它如实标注来源
  let source: "ip" | "fixed" = location ? "fixed" : "ip";
  if (!location && config.weatherConfig.followVisitor) {
    const adminCity = config.weatherConfig.location.trim();
    if (adminCity) {
      location = adminCity;
      // 后台明确配置了城市，定位来源就该是 fixed，而不是沿用初始的 ip
      source = "fixed";
    } else {
      // 后台没填城市才回退到 Cloudflare 已按访客 IP 解析好的经纬度，无需再调第三方 IP 定位服务
      const cf = c.req.raw.cf;
      const lat = Number(cf?.latitude);
      const lon = Number(cf?.longitude);
      // 截断到 2 位小数：和风要求如此，也能让同城访客归并到同一个缓存键
      const coords =
        Number.isFinite(lat) && Number.isFinite(lon) && lat && lon ? `${lon.toFixed(2)},${lat.toFixed(2)}` : "";
      // 拿到了 cf 经纬度才是真按访客 IP 定位；拿不到就仍然没有位置可用
      if (coords) {
        location = coords;
        source = "ip";
      }
    }
  }
  if (!location) return c.json({ code: 400, message: "location 不能为空" }, 400);

  const key = config.weatherConfig.apiKey.trim() || c.env.QWEATHER_KEY;
  if (!key) return c.json({ code: 503, message: "天气密钥未配置" }, 503);

  try {
    // 先解析城市（结果按解析出的 id 复用，定位与天气各缓存一层）
    let city = cityCache.get(location);
    if (!city || city.expiresAt <= Date.now()) {
      const lookup = await fetchWithTimeout(
        `https://geoapi.qweather.com/v2/city/lookup?location=${encodeURIComponent(location)}&key=${key}`,
      );
      if (!lookup.ok) {
        await logUtilityFailure(db, c, "天气查询", `城市查询失败：HTTP ${lookup.status}（location=${location}）`);
        return c.json({ code: lookup.status, message: "城市查询失败" }, 502);
      }
      const lookupData = (await lookup.json()) as { location?: Array<{ id: string; name: string }> };
      const found = lookupData.location?.[0];
      if (!found) {
        await logUtilityFailure(db, c, "天气查询", `城市不存在（location=${location}）`);
        return c.json({ code: 404, message: "城市不存在" }, 404);
      }
      city = { id: found.id, name: found.name, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS };
      cacheSet(cityCache, location, city);
    }

    // 缓存键用城市 id，而不是原始 location：跟随访客位置时经纬度千差万别，
    // 只有按城市复用，5 分钟内的天气结果才真正命中。
    const cached = weatherCache.get(city.id);
    if (cached && cached.expiresAt > Date.now()) {
      return c.json(cached.data);
    }

    const weather = await fetchWithTimeout(`https://devapi.qweather.com/v7/weather/now?location=${city.id}&key=${key}`);
    if (!weather.ok) {
      await logUtilityFailure(db, c, "天气查询", `天气数据查询失败：HTTP ${weather.status}（${city.name}）`);
      return c.json({ code: weather.status, message: "天气查询失败" }, 502);
    }
    // 带上和风反查到的真实城市名，前台据此显示，避免只能显示配置里写死的城市
    const weatherData = { ...((await weather.json()) as Record<string, unknown>), locationName: city.name, source };
    cacheSet(weatherCache, city.id, { data: weatherData, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS });
    return c.json(weatherData);
  } catch (error) {
    await logUtilityFailure(db, c, "天气查询", `天气请求异常：${error instanceof Error ? error.message : String(error)}`);
    return c.json({ code: 502, message: "天气请求失败" }, 502);
  }
});

// ===== 网易云音乐歌单：歌单 id → 曲目列表 + 可直接播放的音频直链 =====
// 前台播放器只认「id」，所以这里统一把 id 换成直链，避免前端依赖第三方域名的签名参数。
const NETEASE_PLAYLIST_LIMIT = 200;
// 导出：诊断逻辑要与真实取数保持同一上限，否则诊断说 200 首、接口只取 100 首
const neteaseCache = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();
const NETEASE_CACHE_TTL_MS = 10 * 60 * 1000;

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

// ===== 歌单持久化兜底缓存 =====
// 内存缓存扛不住 Worker 被冷启动/重调度，网易云一旦被风控（CF 出口 IP 常见 code=-462）
// 前台音乐就直接没了。把上次成功的歌单落一份到 D1 的 site_settings，
// 下次再被风控就先吐兜底数据，至少播放器还有歌可放。
const NETEASE_CACHE_KEY = "neteasePlaylistCache";
// 兜底 TTL 放宽到 7 天：它是"上次成功"的旧数据，只在实时接口全挂时用。
// 但直链有有效期，存太久会全是过期 403 链接，所以仍会过期，过期后照常返回失败。
const NETEASE_FALLBACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type NeteaseFallbackEntry = {
  data: Record<string, unknown>;
  expiresAt: number;
};

async function loadNeteaseFallback(db: DrizzleD1Database<typeof schema>, id: string): Promise<NeteaseFallbackEntry | null> {
  try {
    const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, NETEASE_CACHE_KEY)).get();
    if (!rows) return null;
    const parsed = JSON.parse(rows.value) as Record<string, NeteaseFallbackEntry>;
    const entry = parsed[id];
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return entry;
  } catch {
    // site_settings 表缺失或数据损坏都只影响兜底能力，不能反过来让主流程失败
    return null;
  }
}

async function saveNeteaseFallback(db: DrizzleD1Database<typeof schema>, id: string, data: Record<string, unknown>) {
  try {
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
    parsed[id] = { data, expiresAt: now + NETEASE_FALLBACK_TTL_MS };
    const keys = Object.keys(parsed).sort((a, b) => (parsed[b]?.expiresAt ?? 0) - (parsed[a]?.expiresAt ?? 0));
    for (const key of keys.slice(8)) delete parsed[key];

    await db
      .insert(siteSettings)
      .values({ key: NETEASE_CACHE_KEY, value: JSON.stringify(parsed) })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: JSON.stringify(parsed) } });
  } catch {
    // 兜底缓存写不进去不影响正常响应，静默即可
  }
}

app.get("/music/playlist", async (c) => {
  const id = (c.req.query("id") || "").trim();
  if (!/^\d{1,12}$/.test(id)) return c.json({ code: 400, message: "歌单 id 无效" }, 400);

  const db = c.get("db");
  const cached = neteaseCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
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
    await logUtilityFailure(db, c, "网易云歌单", `歌单 ${id} 获取失败：${reason}${node}`, { appendSuppressedSuffix: false });
    // 实时接口全挂了：有兜底缓存就先吐旧数据，让播放器至少还有歌可放
    const fallback = await loadNeteaseFallback(db, id);
    if (fallback) {
      neteaseCache.set(id, { data: fallback.data, expiresAt: Date.now() + NETEASE_CACHE_TTL_MS });
      return c.json({ ...fallback.data, degraded: true, degradedReason: reason });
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
    // 记一条失败日志：这是用户最常遇到的「歌单获取不了」，比逐个 VIP 曲目更值得留痕。
    // 带节点信息：区域版权是按出口 IP/机房判定的，不知道节点就无法判断是谁在限制。
    // signature 只取歌单 id，让 6 小时窗口按歌单去重，而不是按百分比文案去重——
    // 否则 7/76 和 8/76 会被当成两个问题各写一条，去重就失效了。
    await logUtilityFailure(
      db,
      c,
      "网易云歌单",
      `歌单 ${id}（${playlist?.name || "未命名"}）共 ${trackIds.length} 首，可用 ${tracks.length} 首，拒绝码分布 ${JSON.stringify(
        payload.unavailable.denied,
      )}${blockedByRegion ? "（区域版权限制）" : ""}${cfNode(c)}`,
      { signature: `netease-playlist:${id}`, appendSuppressedSuffix: true },
    );
  }

  neteaseCache.set(id, { data: payload, expiresAt: Date.now() + NETEASE_CACHE_TTL_MS });
  if (neteaseCache.size > 20) {
    const oldest = neteaseCache.keys().next().value;
    if (oldest !== undefined) neteaseCache.delete(oldest);
  }
  // 只缓存"确实有歌可放"的结果，否则兜底会吐一份空歌单
  if (tracks.length > 0) {
    // 不阻塞响应：写入失败只损失兜底能力
    try {
      c.executionCtx.waitUntil(saveNeteaseFallback(db, id, payload));
    } catch {
      await saveNeteaseFallback(db, id, payload).catch(() => {});
    }
  }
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
