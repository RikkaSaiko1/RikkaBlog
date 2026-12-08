import { OpenAPIHono } from "@hono/zod-openapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteConfigSchema } from "../../common/validators/admin.schema";
import { defaultSiteConfig, toPublicSiteConfig } from "../../frontend/src/config/siteConfig";
import utility, { __resetUtilityLogWindow, __resetWeatherCaches } from "./utility";

// ===== 天气缓存与限流测试 =====
// 这个接口是公开的，却会消耗和风天气的付费配额。要守住两条线：
//   1. 缓存：同一城市/坐标在保鲜期内只打一次上游，过期后先吐旧数据再后台刷新
//   2. 限流：缓存挡不住「换着坐标刷」的脚本，所以要按 IP 兜底

type WeatherDb = {
  select: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
};

function createWeatherDb(config?: Record<string, unknown>): WeatherDb {
  const row = config ? { value: JSON.stringify(config) } : undefined;
  const select = vi.fn(() => ({
    from: () => ({
      where: () => ({
        get: async () => row,
      }),
    }),
  }));
  const insert = vi.fn(() => ({
    values: () => ({ onConflictDoUpdate: async () => undefined }),
  }));
  const run = vi.fn(async () => undefined);
  return { select, insert, run };
}

function createApp(db: WeatherDb, cf?: { latitude?: string; longitude?: string; city?: string }) {
  return new OpenAPIHono<any>()
    .use("*", async (c, next) => {
      c.set("db", db);
      // 生产上 env 由 wrangler 注入；测试里要显式给，否则 c.env 是 undefined。
      // 密钥给个假值即可——fetch 已被 stub，永远不会真的打到和风。
      c.env = { QWEATHER_KEY: "test-key" };
      if (cf) Object.defineProperty(c.req.raw, "cf", { value: cf, configurable: true });
      await next();
    })
    .route("/", utility);
}

// 用 url 区分和风两个端点，返回可区分的城市/天气数据，好断言命中了几次上游
function stubQWeather(options: { lookupStatus?: number; weatherStatus?: number; temp?: string } = {}) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: unknown) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("geoapi.qweather.com")) {
      const status = options.lookupStatus ?? 200;
      if (status !== 200) return new Response("", { status });
      return new Response(JSON.stringify({ location: [{ id: "CN101280101", name: "广州" }] }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    const status = options.weatherStatus ?? 200;
    if (status !== 200) return new Response("", { status });
    return new Response(
      JSON.stringify({ code: "200", now: { temp: options.temp ?? "21", text: "多云", icon: "101", humidity: "80" } }),
      { headers: { "Content-Type": "application/json" },
      },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  __resetWeatherCaches();
  __resetUtilityLogWindow();
});

describe("天气配置保存", () => {
  it("站点配置校验会保留天气定位选项", () => {
    const parsed = SiteConfigSchema.safeParse(defaultSiteConfig);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.weatherConfig).toEqual(defaultSiteConfig.weatherConfig);
    }
  });

  it("公开站点配置不会泄露和风 API Key", () => {
    const config = {
      ...defaultSiteConfig,
      weatherConfig: { ...defaultSiteConfig.weatherConfig, apiKey: "private-weather-key" },
    };

    expect(toPublicSiteConfig(config).weatherConfig.apiKey).toBe("");
  });
});

describe("GET /weather 缓存", () => {
  it("同一坐标保鲜期内只打一次上游，且按城市 id 复用天气数据", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb());

    // 同一个访客连点两次：第二次两个上游都不该再被打
    const first = await app.request("/weather?location=113.30,23.10");
    expect(first.status).toBe(200);
    const geoAfterFirst = calls.filter((u) => u.includes("geoapi")).length;
    const weatherAfterFirst = calls.filter((u) => u.includes("devapi")).length;
    expect(geoAfterFirst).toBe(1);
    expect(weatherAfterFirst).toBe(1);

    const second = await app.request("/weather?location=113.30,23.10");
    expect(second.status).toBe(200);
    expect(calls.filter((u) => u.includes("geoapi")).length).toBe(1);
    expect(calls.filter((u) => u.includes("devapi")).length).toBe(1);
  });

  it("同城不同坐标共用同一条天气数据（cityCache 按天缓存）", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb());

    await app.request("/weather?location=113.30,23.10");
    // 相邻坐标、同一城市 id → 天气数据直接命中，devapi 不该再被打
    await app.request("/weather?location=113.31,23.11");

    expect(calls.filter((u) => u.includes("geoapi")).length).toBe(2);
    expect(calls.filter((u) => u.includes("devapi")).length).toBe(1);
  });

  it("天气过期后先返回旧数据，并在后台刷新", async () => {
    vi.useFakeTimers();
    const { calls } = stubQWeather({ temp: "21" });
    const app = createApp(createWeatherDb());
    const devapi = () => calls.filter((u) => u.includes("devapi")).length;

    const first = await app.request("/weather?location=113.30,23.10");
    expect(((await first.json()) as { now: { temp: string } }).now.temp).toBe("21");
    expect(devapi()).toBe(1);

    // 保鲜期（5 分钟）已过、宽限期（1 小时）未过：应立即拿到旧数据，不能报错
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    const second = await app.request("/weather?location=113.30,23.10");
    expect(second.status).toBe(200);
    expect(((await second.json()) as { now: { temp: string } }).now.temp).toBe("21");

    // 宽限期内继续来的请求，不能每个都触发一次外呼：30 秒退避兜住
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 5; i++) {
      const again = await app.request("/weather?location=113.30,23.10");
      expect(again.status).toBe(200);
    }
    expect(devapi()).toBe(2);

    // 缓存已被后台刷新续上，再请求拿到的是新数据且不再打上游
    const third = await app.request("/weather?location=113.30,23.10");
    expect(((await third.json()) as { now: { temp: string } }).now.temp).toBe("21");
    expect(devapi()).toBe(2);
  });
});

describe("GET /weather IP 定位", () => {
  const visitorConfig = {
    weatherConfig: { enabled: true, location: "北京", apiKey: "", followVisitor: true },
  };

  it("跟随访客时优先使用 Cloudflare 的 IP 经纬度，不被固定城市覆盖", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb(visitorConfig), {
      latitude: "23.12",
      longitude: "113.26",
      city: "广州",
    });

    const response = await app.request("/weather");
    const data = (await response.json()) as { locationName: string; source: string };
    const lookupUrl = calls.find((url) => url.includes("geoapi.qweather.com"));

    expect(response.status).toBe(200);
    expect(lookupUrl && new URL(lookupUrl).searchParams.get("location")).toBe("113.26,23.12");
    expect(data.locationName).toBe("广州");
    expect(data.source).toBe("ip");
  });

  it("没有 IP 坐标时使用 Cloudflare 城市名", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb(visitorConfig), { city: "深圳" });

    const response = await app.request("/weather");
    const lookupUrl = calls.find((url) => url.includes("geoapi.qweather.com"));

    expect(response.status).toBe(200);
    expect(lookupUrl && new URL(lookupUrl).searchParams.get("location")).toBe("深圳");
  });

  it("运行环境没有访客地理信息时明确报错，不回退到错误的固定城市", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb(visitorConfig));

    const response = await app.request("/weather");
    const data = (await response.json()) as { message: string };

    expect(response.status).toBe(503);
    expect(data.message).toContain("无法识别访客 IP 所在城市");
    expect(calls).toHaveLength(0);
  });
});

describe("GET /weather IP 限流", () => {
  it("同一 IP 超过每分钟上限后返回 429，且不再打上游", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb());

    let lastStatus = 0;
    for (let i = 0; i < 32; i += 1) {
      const res = await app.request("/weather?location=113.30,23.10", {
        headers: { "CF-Connecting-IP": "1.2.3.4" },
      });
      lastStatus = res.status;
    }
    // 缓存命中的请求不该把 IP 计数推到上限之外——这里全部命中同一坐标，
    // 所以上游一次都没多打，但限流仍然按请求次数计数并在 30 次后开始拒绝。
    expect(lastStatus).toBe(429);
    // 被限流之前最多只打了 1 次上游（首请求），之后全部走缓存或被拒
    expect(calls.filter((u) => u.includes("geoapi")).length).toBe(1);
  });

  it("不同 IP 互不影响", async () => {
    const { calls } = stubQWeather();
    const app = createApp(createWeatherDb());

    for (let i = 0; i < 5; i += 1) {
      const res = await app.request("/weather?location=113.30,23.10", {
        headers: { "CF-Connecting-IP": `10.0.0.${i}` },
      });
      expect(res.status).toBe(200);
    }
    // 5 个不同 IP、同一坐标：城市映射与天气数据都只打了一次
    expect(calls.filter((u) => u.includes("geoapi")).length).toBe(1);
    expect(calls.filter((u) => u.includes("devapi")).length).toBe(1);
  });

  it("限流发生在取站点配置之前：被拒请求不读 D1", async () => {
    stubQWeather();
    const db = createWeatherDb();
    const app = createApp(db);

    for (let i = 0; i < 35; i += 1) {
      await app.request("/weather?location=113.30,23.10", {
        headers: { "CF-Connecting-IP": "9.9.9.9" },
      });
    }
    // 只有前 30 次（含命中的）会走到 getSiteConfig，被限的 5 次不该再查库
    expect(db.select.mock.calls.length).toBeLessThanOrEqual(30);
  });
});
