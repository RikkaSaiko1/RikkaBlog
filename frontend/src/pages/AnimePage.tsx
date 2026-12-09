import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ANIME_STATUS_LABEL,
  type AnimeCommentResponse,
  type AnimeEntry,
  type AnimeReview,
  type AnimeStatus,
} from "../config/animeList";
import { fetchWithAuth, useAuth } from "../hooks/useAuth";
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

// 吐槽时间只显示到「天」就够了，弹窗里没必要精确到分钟
function commentDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// 锐评时间显示到分钟——站内评论通常就几条，精确一点更有用
function reviewDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 超过 5 行的吐槽默认折叠——长文会把弹层撑成一篇小作文，
// 想看的人点「展开」即可。是否折叠按实际渲染高度判断，
// 不能只看字数：窄屏 3 行、宽屏 1 行，字数阈值永远对不准。
const COMMENT_COLLAPSE_LINES = 5;

function CommentText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [collapsible, setCollapsible] = useState(false);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node) return;
    const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight) || 20;
    setCollapsible(node.scrollHeight > lineHeight * COMMENT_COLLAPSE_LINES + 2);
  }, [text]);

  return (
    <div className="anime-detail-comment-text-wrap">
      <p
        ref={textRef}
        className={`anime-detail-comment-text${collapsible && !expanded ? " is-collapsed" : ""}`}
      >
        {text}
      </p>
      {collapsible && (
        <button
          className="anime-detail-comment-toggle"
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "收起" : "展开"}
        </button>
      )}
    </div>
  );
}

// 追番页：数据来自数据库，后台 /admin#anime 增删改后这里立即反映。
// staleTime 压到 30s 并强制每次挂载重取：后端 /api/anime 会在数据陈旧时
// 后台从 Bangumi 拉一次，所以刷新页面就能看到 bgm 上的最新改动。
export default function AnimePage() {
  const [filter, setFilter] = useState<AnimeStatus | "all">("all");
  // 点击卡片打开详情弹窗；null = 关闭
  const [detail, setDetail] = useState<AnimeEntry | null>(null);
  // 详情 footer 的「吐槽」按钮打开的二级弹层，收纳我的吐槽和 Bangumi 短评
  const [commentsOpen, setCommentsOpen] = useState(false);
  // 详情 footer 的「锐评」按钮打开的二级弹层，收纳站内用户评论
  const [reviewsOpen, setReviewsOpen] = useState(false);
  const [reviewDraft, setReviewDraft] = useState("");
  const queryClient = useQueryClient();
  const { isAuthenticated, user, login } = useAuth();

  const query = useQuery({
    queryKey: ["anime"],
    queryFn: contentApi.anime,
    staleTime: 30_000,
    refetchOnMount: "always",
  });

  const list = query.data ?? [];

  // 吐槽随弹窗按需拉取：只有打开详情且条目有 bangumiId 时才请求。
  // 用 infinite query 做滚动续拉——Bangumi 上动辄上千条，一次全拉不现实。
  const detailBangumiId = detail?.bangumiId ?? null;
  const commentsQuery = useInfiniteQuery({
    queryKey: ["anime-comments", detailBangumiId],
    queryFn: ({ pageParam }) => contentApi.animeComments(detailBangumiId as number, 10, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.hasMore ? last.nextOffset : undefined),
    enabled: typeof detailBangumiId === "number",
    staleTime: 5 * 60_000,
  });
  const commentPages = commentsQuery.data?.pages ?? [];
  const comments = commentPages.flatMap((page) => page.comments);
  const commentTotal = commentPages[0]?.total ?? 0;

  // 锐评的目标 slug：优先用 bangumiId（同步/重建库后依然稳定），
  // 没有 bangumiId 的本地条目退回用条目 id。与后端 targetExists 的归一化一致。
  const reviewSlug = detail ? String(detail.bangumiId ?? detail.id) : null;
  const reviewsKey = ["anime-reviews", reviewSlug] as const;
  const reviewsQuery = useQuery({
    queryKey: reviewsKey,
    queryFn: () => contentApi.animeReviews(reviewSlug as string),
    enabled: Boolean(detail),
    staleTime: 30_000,
  });
  const reviews = reviewsQuery.data ?? [];

  const createReview = useMutation({
    mutationFn: async (content: string) => {
      const response = await fetchWithAuth("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "anime", targetSlug: reviewSlug, content }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message || "发表锐评失败");
      }
      return (await response.json()) as AnimeReview;
    },
    onSuccess: async () => {
      setReviewDraft("");
      await queryClient.invalidateQueries({ queryKey: reviewsKey });
    },
  });

  const deleteReview = useMutation({
    mutationFn: async (id: string) => {
      const response = await fetchWithAuth(`/api/comments/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message || "删除锐评失败");
      }
      return response.json();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: reviewsKey });
    },
  });
  const canDeleteReview = (review: AnimeReview) => user?.role === "admin" || review.user.id === user?.id;

  // 滚到底自动续拉：观察列表末尾的哨兵元素，进入视口就 fetchNextPage。
  // 必须判断 isFetchingNextPage，否则 IntersectionObserver 会在等待期间连发多次。
  const commentsEndRef = useRef<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = commentsQuery;
  useEffect(() => {
    if (!commentsOpen || isFetchingNextPage || !hasNextPage) return;
    const sentinel = commentsEndRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void fetchNextPage();
      },
      { root: sentinel.closest(".anime-comments-body"), rootMargin: "160px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [commentsOpen, hasNextPage, isFetchingNextPage, fetchNextPage, comments.length]);

  // 二级弹层跟着详情一起开合，避免关掉详情后它残留在下一部番上
  const openDetail = (entry: AnimeEntry) => {
    setCommentsOpen(false);
    setReviewsOpen(false);
    setReviewDraft("");
    createReview.reset();
    deleteReview.reset();
    setDetail(entry);
  };
  const closeDetail = () => {
    setCommentsOpen(false);
    setReviewsOpen(false);
    setDetail(null);
  };

  const counts = useMemo(() => {
    const map = new Map<AnimeStatus | "all", number>([["all", list.length]]);
    for (const entry of list) {
      map.set(entry.status, (map.get(entry.status) ?? 0) + 1);
    }
    return map;
  }, [list]);

  const shown = filter === "all" ? list : list.filter((entry) => entry.status === filter);

  // 弹窗打开时锁滚动 + 支持 Esc 关闭（<dialog open> 不是 showModal()，
  // 浏览器不会自带这两个行为，得手动补）。Esc 先关二级弹层（锐评 / 吐槽）。
  useEffect(() => {
    if (!detail) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (reviewsOpen) {
        setReviewsOpen(false);
        return;
      }
      if (commentsOpen) {
        setCommentsOpen(false);
        return;
      }
      setDetail(null);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [detail, commentsOpen, reviewsOpen]);

  return (
    <div className="page-shell anime-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">ANIME / 追番</span>
          <h1>邪王のアニメ部屋</h1>
          <p>记录看到第几集，顺便吐槽一下当时的想法。</p>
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
                  role="button"
                  tabIndex={0}
                  aria-label={`查看《${entry.title}》详情`}
                  onClick={() => openDetail(entry)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openDetail(entry);
                    }
                  }}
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
                      {entry.title}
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

      {detail && (
        <div className="command-panel open" role="presentation" onMouseDown={closeDetail}>
          <dialog
            className="prototype-dialog anime-detail-dialog"
            open
            aria-label={`《${detail.title}》详情`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span className="eyebrow">
                  {ANIME_STATUS_LABEL[detail.status]}
                  {dateText(detail) ? ` · ${dateText(detail)}` : ""}
                </span>
                <h2>{detail.title}</h2>
              </div>
              <button className="icon-button" type="button" aria-label="关闭详情" onClick={closeDetail}>
                ×
              </button>
            </header>

            <div className="anime-detail">
              <div className="anime-detail-cover">
                {detail.cover ? (
                  <img src={detail.cover} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span
                    className="anime-tile-cover-fallback"
                    style={{ "--anime-hue": String(coverHue(detail.title)) } as React.CSSProperties}
                  >
                    {detail.title.slice(0, 1)}
                  </span>
                )}
              </div>

              <div className="anime-detail-body">
                <div className="anime-detail-body-inner">
                  <div className="anime-detail-facts">
                    <div className="anime-detail-fact">
                      <span>进度</span>
                      <strong>{progressText(detail)}</strong>
                    </div>
                    <div className="anime-detail-fact">
                      <span>我的评分</span>
                      <strong>{ratingText(detail) ?? "未评分"}</strong>
                    </div>
                    <div className="anime-detail-fact">
                      <span>Bangumi 均分</span>
                      <strong>{scoreText(detail) ?? "暂无"}</strong>
                    </div>
                    <div className="anime-detail-fact">
                      <span>播出</span>
                      <strong>{dateText(detail) ?? "未知"}</strong>
                    </div>
                  </div>

                  {progressPercent(detail) !== null && (
                    <div className="anime-detail-progress" aria-label={`进度 ${progressPercent(detail)}%`}>
                      <span
                        className="anime-tile-progress-bar"
                        style={{ width: `${progressPercent(detail)}%` }}
                      />
                    </div>
                  )}

                  {detail.tags && detail.tags.length > 0 && (
                    <div className="anime-detail-tags">
                      {detail.tags.map((tag) => (
                        <span className="tag" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <section className="anime-detail-section anime-detail-section-summary">
                    <h3>简介</h3>
                    <p className="anime-detail-summary">{detail.summary || "还没有简介。"}</p>
                  </section>
                </div>
              </div>
            </div>

            <footer>
              <div className="anime-detail-footer-actions">
                <button
                  className="button ghost anime-detail-comments-button"
                  type="button"
                  onClick={() => {
                    setReviewsOpen(false);
                    setCommentsOpen(true);
                  }}
                >
                  吐槽
                  {commentTotal > 0 ? (
                    <span className="anime-detail-comments-button-count">{commentTotal}</span>
                  ) : null}
                </button>
                <button
                  className="button ghost anime-detail-comments-button"
                  type="button"
                  onClick={() => {
                    setCommentsOpen(false);
                    setReviewsOpen(true);
                  }}
                >
                  锐评
                  {reviews.length > 0 ? (
                    <span className="anime-detail-comments-button-count">{reviews.length}</span>
                  ) : null}
                </button>
                {detail.bangumiId ? (
                  <a
                    className="button ghost"
                    href={`https://bgm.tv/subject/${detail.bangumiId}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    在 Bangumi 查看
                  </a>
                ) : null}
              </div>
              <button className="button primary" type="button" onClick={closeDetail}>
                关闭
              </button>
            </footer>
          </dialog>
        </div>
      )}

      {detail && commentsOpen && (
        <div
          className="command-panel open anime-comments-panel"
          role="presentation"
          onMouseDown={() => setCommentsOpen(false)}
        >
          <dialog
            className="prototype-dialog anime-comments-dialog"
            open
            aria-label={`《${detail.title}》吐槽`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span className="eyebrow">吐槽</span>
                <h2>{detail.title}</h2>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="关闭吐槽"
                onClick={() => setCommentsOpen(false)}
              >
                ×
              </button>
            </header>

            <div className="anime-comments-body">
              <section className="anime-detail-section">
                <h3>我的吐槽</h3>
                <p className="anime-detail-note">{detail.note || "还没写吐槽。"}</p>
              </section>

              {detail.bangumiId ? (
                <section className="anime-detail-section anime-detail-section-comments">
                  <h3>
                    Bangumi 吐槽
                    {commentTotal > 0 ? (
                      <span className="anime-detail-comments-count">共 {commentTotal} 条</span>
                    ) : null}
                  </h3>
                  {commentsQuery.isPending ? (
                    <p className="anime-detail-comments-empty">正在读取吐槽…</p>
                  ) : comments.length === 0 ? (
                    <p className="anime-detail-comments-empty">这部番还没有短评。</p>
                  ) : (
                    <>
                      <ul className="anime-detail-comments">
                        {comments.map((comment) => {
                          const time = commentDate(comment.updatedAt);
                          return (
                            <li className="anime-detail-comment" key={comment.id}>
                              <span className="anime-detail-comment-avatar">
                                {comment.avatar ? (
                                  <img src={comment.avatar} alt="" loading="lazy" decoding="async" />
                                ) : (
                                  comment.nickname.slice(0, 1)
                                )}
                              </span>
                              <div className="anime-detail-comment-main">
                                <div className="anime-detail-comment-head">
                                  <span className="anime-detail-comment-name" title={comment.nickname}>
                                    {comment.nickname}
                                  </span>
                                  {comment.rate !== null && (
                                    <span className="anime-detail-comment-rate">{comment.rate} 分</span>
                                  )}
                                  {time && <span>{time}</span>}
                                </div>
                                <CommentText text={comment.comment} />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="anime-detail-comments-more" ref={commentsEndRef}>
                        {commentsQuery.isFetchingNextPage
                          ? "正在加载更多吐槽…"
                          : commentsQuery.hasNextPage
                            ? "继续下滑加载更多"
                            : "没有更多吐槽了"}
                      </div>
                    </>
                  )}
                </section>
              ) : null}
            </div>

            <footer>
              <span />
              <button className="button primary" type="button" onClick={() => setCommentsOpen(false)}>
                关闭
              </button>
            </footer>
          </dialog>
        </div>
      )}

      {detail && reviewsOpen && (
        <div
          className="command-panel open anime-comments-panel"
          role="presentation"
          onMouseDown={() => setReviewsOpen(false)}
        >
          <dialog
            className="prototype-dialog anime-comments-dialog anime-reviews-dialog"
            open
            aria-label={`《${detail.title}》锐评`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span className="eyebrow">锐评</span>
                <h2>{detail.title}</h2>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="关闭锐评"
                onClick={() => setReviewsOpen(false)}
              >
                ×
              </button>
            </header>

            <div className="anime-comments-body">
              {isAuthenticated ? (
                <form
                  className="anime-review-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (reviewDraft.trim() && !createReview.isPending) createReview.mutate(reviewDraft.trim());
                  }}
                >
                  <label htmlFor="anime-review-input">说两句</label>
                  <textarea
                    id="anime-review-input"
                    required
                    maxLength={1000}
                    value={reviewDraft}
                    placeholder="看完这部番想说点什么…"
                    onChange={(event) => setReviewDraft(event.target.value)}
                  />
                  <div className="anime-review-form-actions">
                    <span className="anime-review-hint">{reviewDraft.length} / 1000</span>
                    <button className="button primary" type="submit" disabled={createReview.isPending || !reviewDraft.trim()}>
                      {createReview.isPending ? "发表中…" : "发表锐评"}
                    </button>
                  </div>
                  {createReview.isError && (
                    <p className="anime-review-error" role="alert">
                      {createReview.error.message}
                    </p>
                  )}
                </form>
              ) : (
                <div className="alert">
                  登录后可发表锐评{" "}
                  <button className="text-button" type="button" onClick={login}>
                    GitHub 登录
                  </button>
                </div>
              )}

              <section className="anime-detail-section anime-detail-section-comments">
                <h3>
                  全部锐评
                  {reviews.length > 0 ? <span className="anime-detail-comments-count">共 {reviews.length} 条</span> : null}
                </h3>
                {reviewsQuery.isPending ? (
                  <p className="anime-detail-comments-empty">正在读取锐评…</p>
                ) : reviewsQuery.isError ? (
                  <p className="anime-detail-comments-empty">读取锐评失败，稍后再试。</p>
                ) : reviews.length === 0 ? (
                  <p className="anime-detail-comments-empty">还没有人锐评，来写第一条。</p>
                ) : (
                  <ul className="anime-detail-comments">
                    {reviews.map((review) => (
                      <li className="anime-detail-comment" key={review.id}>
                        <span className="anime-detail-comment-avatar">
                          {review.user.avatarUrl ? (
                            <img src={review.user.avatarUrl} alt="" loading="lazy" decoding="async" />
                          ) : (
                            review.user.username.slice(0, 1)
                          )}
                        </span>
                        <div className="anime-detail-comment-main">
                          <div className="anime-detail-comment-head">
                            <span className="anime-detail-comment-name" title={review.user.username}>
                              {review.user.username}
                            </span>
                            <span>{reviewDate(review.createdAt)}</span>
                            {canDeleteReview(review) && (
                              <button
                                className="anime-detail-comment-delete"
                                type="button"
                                disabled={deleteReview.isPending}
                                onClick={() => deleteReview.mutate(review.id)}
                              >
                                删除
                              </button>
                            )}
                          </div>
                          <CommentText text={review.content} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <footer>
              <span />
              <button className="button primary" type="button" onClick={() => setReviewsOpen(false)}>
                关闭
              </button>
            </footer>
          </dialog>
        </div>
      )}
    </div>
  );
}
