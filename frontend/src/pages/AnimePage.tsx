import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ANIME_STATUS_LABEL, type AnimeEntry, type AnimeStatus } from "../config/animeList";
import { contentApi } from "../services/content";

// 筛选项顺序即页面上的按钮顺序：默认落在「全部」
const FILTERS: Array<{ key: AnimeStatus | "all"; label: string }> = [
  { key: "all", label: "全部" },
  { key: "watching", label: "在追" },
  { key: "completed", label: "已看完" },
  { key: "paused", label: "搁置" },
  { key: "planned", label: "想看" },
  { key: "dropped", label: "抛弃" },
];

// 封面留空时用标题首字做占位。色相由标题哈希决定，同一部番颜色固定，
// 不会因为刷新/重新排序而变色。
function coverHue(title: string) {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) % 360;
  }
  return hash;
}

function progressPercent(entry: AnimeEntry) {
  // 已看完直接满格：只改状态就够了，不必再回头补 watched
  if (entry.status === "completed") return 100;
  if (entry.total === null || entry.total <= 0) return null;
  const watched = entry.watched ?? 0;
  return Math.min(100, Math.round((watched / entry.total) * 100));
}

function progressText(entry: AnimeEntry) {
  const watched = entry.status === "completed" ? (entry.total ?? entry.watched ?? 0) : (entry.watched ?? 0);
  if (entry.total !== null && entry.total > 0) {
    return `${watched} / ${entry.total} 话`;
  }
  return watched > 0 ? `第 ${watched} 话` : "待补";
}

function ratingText(entry: AnimeEntry) {
  return entry.ratingX10 === null ? null : (entry.ratingX10 / 10).toFixed(1);
}

// Bangumi 全站均分，与「我的评分」区分展示
function scoreText(entry: AnimeEntry) {
  return typeof entry.scoreX10 === "number" ? (entry.scoreX10 / 10).toFixed(1) : null;
}

// 优先显示 Bangumi 原始播出日期（2021-01-09），没有才退回季度（2021 冬）
function dateText(entry: AnimeEntry) {
  return entry.airDate ?? entry.season;
}

// 追番页：数据来自数据库，后台 /admin#anime 增删改后这里立即反映。
// staleTime 压到 30s 并强制每次挂载重取：后端 /api/anime 会在数据陈旧时
// 后台从 Bangumi 拉一次，所以刷新页面就能看到 bgm 上的最新改动。
export default function AnimePage() {
  const [filter, setFilter] = useState<AnimeStatus | "all">("all");
  const query = useQuery({
    queryKey: ["anime"],
    queryFn: contentApi.anime,
    staleTime: 30_000,
    refetchOnMount: "always",
  });

  const list = query.data ?? [];

  const counts = useMemo(() => {
    const map = new Map<AnimeStatus | "all", number>([["all", list.length]]);
    for (const entry of list) {
      map.set(entry.status, (map.get(entry.status) ?? 0) + 1);
    }
    return map;
  }, [list]);

  const shown = filter === "all" ? list : list.filter((entry) => entry.status === filter);

  return (
    <div className="page-shell anime-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">ANIME / 追番</span>
          <h1>正在追的番</h1>
          <p>记录看到第几集，顺便留一句当时的想法。</p>
        </div>
        <span className="counter">{list.length} 部</span>
      </header>

      {query.isLoading ? (
        <div className="anime-grid" aria-busy="true" aria-label="正在读取追番记录">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="anime-skeleton" key={index} aria-hidden="true">
              <div className="anime-skeleton-cover" />
              <div className="anime-skeleton-body">
                <span className="anime-skeleton-line is-title" />
                <span className="anime-skeleton-line is-meta" />
                <span className="anime-skeleton-line is-bar" />
              </div>
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <div className="empty-state">
          <strong>追番记录加载失败</strong>
          <p>{query.error instanceof Error ? query.error.message : "请稍后重试"}</p>
        </div>
      ) : list.length === 0 ? (
        <div className="empty-state">
          <strong>还没有追番记录</strong>
          <p>登录后到后台「追番」板块添加第一部番剧。</p>
        </div>
      ) : (
        <>
          <div className="anime-filters" role="tablist" aria-label="按状态筛选">
            {FILTERS.map((item) => {
              const count = counts.get(item.key) ?? 0;
              // 数量为 0 的分类不渲染，避免点进去看到空列表
              if (item.key !== "all" && count === 0) return null;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === item.key}
                  className={`anime-filter${filter === item.key ? " is-active" : ""}`}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                  <span className="anime-filter-count">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="anime-grid">
            {shown.map((entry, index) => {
              const percent = progressPercent(entry);
              const rating = ratingText(entry);
              const score = scoreText(entry);
              const date = dateText(entry);
              return (
                // key 里带 filter：切换分类时整批重新挂载，入场动画会重播
                <article
                  key={`${filter}-${entry.id}`}
                  className={`anime-tile is-${entry.status}`}
                  style={{ animationDelay: `${Math.min(index * 45, 360)}ms` }}
                >
                  <div className="anime-tile-cover">
                    {entry.cover ? (
                      <img src={entry.cover} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span
                        className="anime-tile-cover-fallback"
                        style={{ "--anime-hue": String(coverHue(entry.title)) } as React.CSSProperties}
                      >
                        {entry.title.slice(0, 1)}
                      </span>
                    )}
                  </div>

                  <div className="anime-tile-body">
                    <h2 className="anime-tile-title" title={entry.title}>
                      {entry.bangumiId ? (
                        <a href={`https://bgm.tv/subject/${entry.bangumiId}`} target="_blank" rel="noreferrer">
                          {entry.title}
                        </a>
                      ) : (
                        entry.title
                      )}
                    </h2>
                    <div className="anime-tile-meta">
                      {date && <span>{date}</span>}
                      {rating && <span className="anime-tile-rating">★ {rating}</span>}
                      {score && (
                        <span className="anime-tile-score" title="Bangumi 全站均分">
                          {score}
                        </span>
                      )}
                    </div>

                    {percent !== null ? (
                      <div className="anime-tile-progress" aria-label={`进度 ${percent}%`}>
                        <span className="anime-tile-progress-track">
                          <span className="anime-tile-progress-bar" style={{ width: `${percent}%` }} />
                        </span>
                        <span className="anime-tile-progress-text">{progressText(entry)}</span>
                      </div>
                    ) : (
                      <span className="anime-tile-progress-text">{progressText(entry)}</span>
                    )}

                    {entry.note && <p className="anime-tile-note">{entry.note}</p>}
                  </div>

                  <span className="anime-tile-status">{ANIME_STATUS_LABEL[entry.status]}</span>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
