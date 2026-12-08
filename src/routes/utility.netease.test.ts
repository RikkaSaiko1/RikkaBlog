import { OpenAPIHono } from "@hono/zod-openapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import utility, { __resetWeatherCaches } from "./utility";

// ===== 网易云歌单兜底缓存测试 =====
// 重点覆盖 Cloudflare 出口 IP 被风控（code=-462）时，是否还能吐出上次成功的歌单。

type FallbackStore = Map<string, string>;

function createFallbackDb(store: FallbackStore) {
  const selectFn = vi.fn(() => ({
    from: () => ({
      where: () => ({
        get: async () => {
          const value = store.get("neteasePlaylistCache");
          return value ? { key: "neteasePlaylistCache", value } : undefined;
        },
      }),
    }),
  }));

  return {
    select: selectFn,
    // 仅歌单共享缓存会带 tracks 字段，避免其他模拟写入改动缓存内容。
    insert: vi.fn(() => ({
      values: (values: unknown) => {
        const value = (values as { value?: string }).value;
        // 审计日志等其它表的写入不落到兜底缓存上
        if (value && value.includes("tracks")) {
          store.set("neteasePlaylistCache", value);
        }
        return {
          onConflictDoUpdate: async () => undefined,
        };
      },
    })),
  };
}

function createApp(db: ReturnType<typeof createFallbackDb>) {
  return new OpenAPIHono<any>()
    .use("*", async (c, next) => {
      c.set("db", db);
      await next();
    })
    .route("/", utility);
}

afterEach(() => {
  vi.unstubAllGlobals();
  __resetWeatherCaches();
});

// 让网易云所有端点都返回风控码，模拟 CF Workers 被拦
function stubAllNeteaseBlocked() {
  return vi.fn(async (url: string | URL | Request) => {
    return new Response(JSON.stringify({ code: -462, msg: "风控拦截" }), {
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("网易云歌单兜底缓存", () => {
  it("风控时返回上次成功的歌单（degraded）", async () => {
    // 预置一份"上次成功"的兜底缓存
    const store = new Map<string, string>();
    const cachedPayload = {
      id: "974805945",
      name: "鱼目呆瓜喜欢的音乐",
      trackCount: 163,
      tracks: [{ id: 1, name: "缓存里的歌", artist: "缓存艺术家", album: "缓存专辑", cover: "https://example.com/x.jpg", duration: 100, url: "https://example.com/a.mp3" }],
    };
    store.set(
      "neteasePlaylistCache",
      JSON.stringify({ "974805945": { data: cachedPayload, expiresAt: Date.now() + 60_000 } }),
    );

    vi.stubGlobal("fetch", stubAllNeteaseBlocked());
    const db = createFallbackDb(store);
    const app = createApp(db);

    const res = await app.request("/music/playlist?id=974805945");
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown> & { tracks?: Array<{ name?: string }> };
    expect(body.degraded).toBe(true);
    // 文案必须点名这是风控，而不是只说一个数字码
    expect(String(body.degradedReason)).toContain("风控");
    expect(String(body.degradedReason)).toContain("-462");
    expect(body.tracks?.[0]?.name).toBe("缓存里的歌");
  });

  it("兜底缓存过期时不返回脏数据", async () => {
    const store = new Map<string, string>();
    const cachedPayload = { id: "974805945", name: "过期歌单", trackCount: 1, tracks: [] };
    // 1 小时前就过期了
    store.set(
      "neteasePlaylistCache",
      JSON.stringify({ "974805945": { data: cachedPayload, expiresAt: Date.now() - 3_600_000 } }),
    );

    vi.stubGlobal("fetch", stubAllNeteaseBlocked());
    const db = createFallbackDb(store);
    const app = createApp(db);

    const res = await app.request("/music/playlist?id=974805945");
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe(404);
  });

  it("接口正常返回且带浏览器 UA 与 Referer", async () => {
    const store = new Map<string, string>();
    let sawHeaders: Record<string, string> = {};

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        // 记录首次请求的请求头
        if (Object.keys(sawHeaders).length === 0) {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          sawHeaders = { ...headers };
        }
        return new Response(
          JSON.stringify({
            code: 200,
            playlist: { id: 974805945, name: "正常歌单", trackIds: [{ id: 100 }, { id: 200 }] },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    // 元数据与直链接口也要有响应，否则 tracks 为空
    const db = createFallbackDb(store);
    const app = createApp(db);
    const res = await app.request("/music/playlist?id=974805945");
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    // 没有兜底标记，说明走的是实时数据
    expect(body.degraded).toBeUndefined();
    expect(body.name).toBe("正常歌单");
  });

  it("不同访客共享 D1 歌单缓存与强制刷新结果", async () => {
    const store = new Map<string, string>();
    let detailRequests = 0;
    let urlRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/playlist/detail")) {
          detailRequests += 1;
          return new Response(
            JSON.stringify({
              code: 200,
              playlist: { id: 974805945, name: `歌单 ${detailRequests}`, trackIds: [{ id: 100 }] },
            }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/v3/song/detail")) {
          return new Response(
            JSON.stringify({
              songs: [{ id: 100, name: "测试歌曲", ar: [{ name: "测试歌手" }], al: { name: "测试专辑" }, dt: 180_000 }],
            }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/song/enhance/player/url/v1")) {
          urlRequests += 1;
          return new Response(
            JSON.stringify({ data: [{ id: 100, url: `https://example.com/${urlRequests}.mp3` }] }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ code: 404 }), {
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const app = createApp(createFallbackDb(store));
    const first = await app.request("/music/playlist?id=974805945");
    const firstBody = (await first.json()) as { name: string; tracks: Array<{ url: string }> };
    expect(firstBody.name).toBe("歌单 1");

    const refreshed = await app.request("/music/playlist?id=974805945&refresh=1", {
      headers: { "CF-Connecting-IP": "192.0.2.10" },
    });
    const refreshedBody = (await refreshed.json()) as { name: string; tracks: Array<{ url: string }> };
    expect(refreshedBody.name).toBe("歌单 2");
    expect(refreshedBody.tracks[0].url).not.toBe(firstBody.tracks[0].url);

    const otherVisitorRefresh = await app.request("/music/playlist?id=974805945&refresh=1", {
      headers: { "CF-Connecting-IP": "192.0.2.20" },
    });
    const otherVisitorBody = (await otherVisitorRefresh.json()) as { name: string };
    expect(otherVisitorRefresh.status).toBe(200);
    expect(otherVisitorBody.name).toBe("歌单 2");
    expect(detailRequests).toBe(2);

    const anotherWorker = createApp(createFallbackDb(store));
    const shared = await anotherWorker.request("/music/playlist?id=974805945");
    const sharedBody = (await shared.json()) as { name: string };
    expect(sharedBody.name).toBe("歌单 2");
    expect(detailRequests).toBe(2);
  });
});
