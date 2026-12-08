import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { contentApi } from "../services/content";
import type { SiteConfig } from "../config/siteConfig";
import { WeatherIcon } from "./WeatherIcons";

function iconLabel(text?: string, icon?: string) {
  return text || (icon ? `天气代码 ${icon}` : "天气");
}

// 天气卡片：直接复用站内 /api/weather（和风天气代理，服务端已做缓存与超时）。
// 密钥未配置或请求失败时静默降级为提示条，不产生报错堆栈。
export default function WeatherCard({ config }: { config: SiteConfig["weatherConfig"] }) {
  const fixedLocation = config.location.trim();
  const location = config.followVisitor ? "" : fixedLocation;

  useEffect(() => {
    if (!config.enabled || !config.followVisitor) return;

    try {
      localStorage.removeItem("weather:precise-location");
    } catch (error) {
      console.warn("清理旧天气定位缓存失败", error);
    }
  }, [config.enabled, config.followVisitor]);

  const query = useQuery({
    queryKey: ["weather", location, config.followVisitor],
    queryFn: () => contentApi.weather(location),
    enabled: config.enabled && (config.followVisitor || location.length > 0),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  if (!config.enabled) return null;

  const now = query.data?.now;
  const place = query.data?.locationName || (config.followVisitor ? "" : fixedLocation);
  const errorMessage = query.error instanceof Error ? query.error.message : "天气暂不可用";
  // 和风图标代码分段：100-199 晴、2xx 云、3xx 雨、4xx 雪、5xx 雾霾
  const mood = now?.icon ? (["sunny", "cloudy", "rainy", "snowy", "hazy"][Math.floor(Number(now.icon) / 100) - 1] ?? "") : "";

  return (
    <aside className={`weather-card${mood ? ` is-${mood}` : ""}`} aria-label="天气">
      {query.isLoading ? (
        <div className="weather-card-loading" role="status">
          <span className="weather-card-spinner" aria-hidden="true" />
          <span>{config.followVisitor ? "正在获取天气" : `正在获取${fixedLocation}天气`}</span>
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
            {place && <span className="weather-card-location">{place}</span>}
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
        </>
      ) : (
        <div className="weather-card-empty">
          {place && <span className="weather-card-location">{place}</span>}
          <small>{errorMessage}</small>
        </div>
      )}
    </aside>
  );
}
