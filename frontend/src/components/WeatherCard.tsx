import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { contentApi } from "../services/content";
import type { SiteConfig } from "../config/siteConfig";
import { WeatherIcon } from "./WeatherIcons";

// GPS 精确定位的结果：和风接口要求的 "经度,纬度" 字符串，以及是否已授权。
// 存 localStorage 是为了授权过一次之后不再弹窗——权限本身由浏览器按 origin 持久化，
// 这里只是把「用户主动要过精确位置」这个意图记住，下次访问直接用。
// 注意：读取结果必须进 state，不能只在 render 里读一次。queryFn 拿的是渲染期的闭包，
// 若 state 不更新，点完按钮后 refetch 拉起的仍是旧的 queryFn（precise 还是空），
// 于是明明拿到了 GPS 坐标却仍按代理出口 IP 出天气，表现为「定位到别的城市」。
const PRECISE_LOCATION_KEY = "weather:precise-location";

function readPreciseLocation(): string {
  try {
    return localStorage.getItem(PRECISE_LOCATION_KEY) ?? "";
  } catch {
    return "";
  }
}

function writePreciseLocation(value: string) {
  try {
    if (value) localStorage.setItem(PRECISE_LOCATION_KEY, value);
    else localStorage.removeItem(PRECISE_LOCATION_KEY);
  } catch {
    // 隐私模式下写不了 localStorage，不影响本次定位
  }
}

function iconLabel(text?: string, icon?: string) {
  return text || (icon ? `天气代码 ${icon}` : "天气");
}

// 天气卡片：直接复用站内 /api/weather（和风天气代理，服务端已做缓存与超时）。
// 密钥未配置或请求失败时静默降级为提示条，不产生报错堆栈。
export default function WeatherCard({ config }: { config: SiteConfig["weatherConfig"] }) {
  const fixedLocation = config.location.trim();
  // 跟随访客位置时不传城市，由服务端按访客 IP 解析
  const location = config.followVisitor ? "" : fixedLocation;
  // 用户点过「精确定位」后优先用 GPS 坐标；没点过则走 IP 定位（服务端按访客 IP 解析）。
  // 必须用 state 而不是每次都读 localStorage：queryFn 是渲染期闭包，
  // state 不变时 refetch 只会重放旧闭包，坐标写盘了也不会真的发出去。
  const [precise, setPrecise] = useState(readPreciseLocation);

  const query = useQuery({
    queryKey: ["weather", location, config.followVisitor, precise],
    queryFn: () => (precise ? contentApi.weatherAt(...(precise.split(",").map(Number) as [number, number])) : contentApi.weather(location)),
    enabled: config.enabled && (config.followVisitor || location.length > 0),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  // 定位态：idle 未点 / locating 等待中 / failed 拿不到（超时、拒绝、不支持）。
  // 必须让状态可见——浏览器定位在没 WiFi 的机器上会静默超时 10 秒，
  // 不反馈的话用户只会觉得「点了没反应」，比报错更糟。
  const [locateState, setLocateState] = useState<"idle" | "locating" | "failed">("idle");

  // 只有在跟随访客模式下才提供 GPS 入口：固定城市是用户自己配的，改它没意义。
  const requestPrecise = () => {
    if (!("geolocation" in navigator)) return;
    setLocateState("locating");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { longitude, latitude } = position.coords;
        // 截断到 2 位小数，与服务端跟随访客时的精度一致：同城访客归并到同一条缓存键
        const value = `${longitude.toFixed(2)},${latitude.toFixed(2)}`;
        writePreciseLocation(value);
        setLocateState("idle");
        // 先更新 state：queryFn 才会拿到新坐标，随后 queryKey 变化自动重取
        setPrecise(value);
        void query.refetch();
      },
      () => {
        // 失败：清掉可能残留的旧坐标，回落到 IP 定位，并把原因亮出来
        writePreciseLocation("");
        setPrecise("");
        setLocateState("failed");
      },
      // 不强制 GPS 芯片，天气只要城市级；maximumAge 让 10 分钟内的结果直接复用，省掉冷启动
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 10 * 60 * 1000 },
    );
  };

  const clearPrecise = () => {
    writePreciseLocation("");
    setPrecise("");
    setLocateState("idle");
    void query.refetch();
  };

  if (!config.enabled) return null;

  const now = query.data?.now;
  // 跟随访客时没拿到城市名，说明定位还没成功，不要显示配置里那个不相干的城市
  const place = query.data?.locationName || (config.followVisitor ? "当前位置" : fixedLocation);
  // 和风图标代码分段：100-199 晴、2xx 云、3xx 雨、4xx 雪、5xx 雾霾
  const mood = now?.icon ? (["sunny", "cloudy", "rainy", "snowy", "hazy"][Math.floor(Number(now.icon) / 100) - 1] ?? "") : "";

  return (
    <aside className={`weather-card${mood ? ` is-${mood}` : ""}`} aria-label="天气">
      {query.isLoading ? (
        <div className="weather-card-loading" role="status">
          <span className="weather-card-spinner" aria-hidden="true" />
          <span>正在获取{config.followVisitor ? "当前位置" : fixedLocation}天气</span>
        </div>
      ) : now ? (
        <>
          <div className="weather-card-main">
            <span className="weather-card-icon" aria-hidden="true">
              <WeatherIcon code={now.icon} />
            </span>
            <div className="weather-card-temp">
              <strong>{now.temp ?? "--"}°</strong>
              <small className="weather-card-text">{iconLabel(now.text, now.icon)}</small>
            </div>
            <span className="weather-card-location">{place}</span>
          </div>
          <dl className="weather-card-meta">
            <div>
              <dt>体感</dt>
              <dd>{now.feelsLike ?? "--"}°</dd>
            </div>
            <div>
              <dt>湿度</dt>
              <dd>{now.humidity ?? "--"}%</dd>
            </div>
            <div>
              <dt>风</dt>
              <dd>
                {now.windDir ?? "--"}
                {now.windScale ? ` ${now.windScale}级` : ""}
              </dd>
            </div>
          </dl>
          {config.followVisitor ? (
            <div className="weather-card-actions">
              <button
                type="button"
                className={`weather-card-precise${locateState === "failed" ? " is-failed" : ""}`}
                onClick={requestPrecise}
                disabled={query.isFetching || locateState === "locating"}
                aria-busy={locateState === "locating"}
              >
                <span aria-hidden="true">{locateState === "locating" ? "⏳" : "📍"}</span>
                {precise ? "重新精确定位" : locateState === "locating" ? "正在定位…" : "精确定位"}
              </button>
              {precise ? (
                <button type="button" className="weather-card-precise is-reset" onClick={clearPrecise} disabled={query.isFetching || locateState === "locating"}>
                  回到 IP 定位
                </button>
              ) : null}
              {locateState === "failed" ? (
                // 明说失败原因与现状：定位没成功，当前显示的是 IP 定位结果
                <span className="weather-card-locate-failed" role="status">
                  定位失败，仍按 IP 显示
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <div className="weather-card-empty">
          <span className="weather-card-location">{place}</span>
          <small>天气暂不可用</small>
        </div>
      )}
    </aside>
  );
}
