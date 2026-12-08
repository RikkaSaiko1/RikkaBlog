import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { useSiteConfig } from "../context/SiteConfigProvider";
import { contentApi, normalizeTags } from "../services/content";
import WeatherCard from "../components/WeatherCard";

// 播放器卡片带的图标/交互代码不小，而它只在首页出现：按需加载，
// 别的路由和首屏 shell 都不用为它买单。Provider 常驻在布局里（见 App.tsx），
// 所以懒加载只会推迟卡片 UI，不会打断已经播着的音乐。
const MusicPlayer = lazy(() => import("../components/MusicPlayer"));

function featureImageStyle(image: string) {
  return { "--feature-image": `url(${JSON.stringify(image)})` } as React.CSSProperties;
}

function formatDay(value?: string | null) {
  if (!value) return "NOW";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "NOW";
  return `${String(date.getMonth() + 1).padStart(2, "0")}.${String(date.getDate()).padStart(2, "0")}`;
}

function renderHeroTitle(text: string) {
  return text.split("\n").map((line, lineIndex) => (
    <span key={lineIndex}>
      {lineIndex > 0 && <br />}
      {line.split(/(\*[^*]+\*)/g).map((part, partIndex) =>
        part.length > 2 && part.startsWith("*") && part.endsWith("*") ? (
          <em key={partIndex}>{part.slice(1, -1)}</em>
        ) : (
          part
        ),
      )}
    </span>
  ));
}

export default function HomePage() {
  const siteConfig = useSiteConfig();
  const postsQuery = useQuery({ queryKey: ["home", "posts"], queryFn: () => contentApi.posts(8) });
  const momentsQuery = useQuery({ queryKey: ["home", "moments"], queryFn: contentApi.moments });
  const projectsQuery = useQuery({ queryKey: ["home", "projects"], queryFn: contentApi.projects });
  const posts = postsQuery.data?.items ?? [];
  const primaryPost = posts[0];
  const secondaryPost = posts[1];
  const latestMoment = momentsQuery.data?.[0];
  const projectCount = projectsQuery.data?.length ?? 0;
  const total = postsQuery.data?.pagination.total ?? posts.length;
  const fallbackCover =
    siteConfig.defaultPostCover || siteConfig.bgImages.find((image) => image.trim()) || "/rikka-bg.jpg";
  const primaryCover = primaryPost?.cover || fallbackCover;
  const secondaryCover = secondaryPost?.cover || latestMoment?.images?.[0] || fallbackCover;

  return (
    <>
      <div className="page-shell">
        <div className="hero-row">
          <section className="hero">
            <span className="eyebrow">{siteConfig.heroEyebrow}</span>
            <div className="hero-profile">
              <img src={siteConfig.avatarUrl} alt={`${siteConfig.authorName}的头像`} />
              <span>
                <strong>{siteConfig.authorName}</strong>
                <small>{siteConfig.heroRole}</small>
              </span>
            </div>
            <h1 className="display-title">{renderHeroTitle(siteConfig.heroTitle)}</h1>
            {siteConfig.heroLead && <p className="lead">{siteConfig.heroLead}</p>}
          </section>

          <div className="hero-aside">
            <WeatherCard config={siteConfig.weatherConfig} />
            <Suspense fallback={null}>
              <MusicPlayer />
            </Suspense>
          </div>
        </div>

        <section className="section">
          <div className="section-heading">
            <div>
              <span className="eyebrow">EDITOR&apos;S PICK</span>
              <h2>从这里开始</h2>
            </div>
            <span className="counter">
              {String(Math.min(posts.length + projectCount, 99)).padStart(2, "0")} / {String(total).padStart(2, "0")}
            </span>
          </div>
          <div className="feature-grid">
            {primaryPost ? (
              <RouterLink
                className="feature-card large ink has-image"
                to={`/blog/${primaryPost.slug}`}
                data-number="FEATURE / 01"
                style={featureImageStyle(primaryCover)}
              >
                <span className="eyebrow">
                  {primaryPost.category || "工程札记"} · {primaryPost.readingTime || 6} MIN
                </span>
                <h3>{primaryPost.title}</h3>
                <p>{primaryPost.summary || "从一个真实问题出发，记录完整的思考与实现过程。"}</p>
                <div className="feature-tags">
                  {(normalizeTags(primaryPost.tags).length
                    ? normalizeTags(primaryPost.tags)
                    : [primaryPost.category || "FIELD NOTE"]
                  )
                    .slice(0, 2)
                    .map((tag) => (
                      <span className="tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                </div>
              </RouterLink>
            ) : (
              <RouterLink
                className="feature-card large ink has-image"
                to="/blog"
                data-number="FEATURE / 01"
                style={featureImageStyle(fallbackCover)}
              >
                <span className="eyebrow">工程札记</span>
                <h3>新的文章正在路上</h3>
                <p>从真实问题出发，记录完整的思考与实现过程。</p>
              </RouterLink>
            )}

            {secondaryPost ? (
              <RouterLink
                className="feature-card accent-wash has-image"
                to={`/blog/${secondaryPost.slug}`}
                data-number="NOTE / 02"
                style={featureImageStyle(secondaryCover)}
              >
                <span className="eyebrow">{secondaryPost.category || "生活切片"}</span>
                <h3>{secondaryPost.title}</h3>
              </RouterLink>
            ) : (
              <RouterLink
                className="feature-card accent-wash has-image"
                to="/moments"
                data-number="NOTE / 02"
                style={featureImageStyle(secondaryCover)}
              >
                <span className="eyebrow">生活切片</span>
                <h3>{latestMoment?.contentMd || "夏夜、灯光与一个不会结束的好梦"}</h3>
              </RouterLink>
            )}

            <RouterLink className="feature-card teal-wash" to="/projects" data-number="BUILD / 03">
              <span className="eyebrow">正在构建</span>
              <h3>近期项目与实验</h3>
              <p>{projectCount || "一些"}个仍在持续生长的小宇宙。</p>
            </RouterLink>
          </div>
        </section>

        <section className="section">
          <div className="section-heading">
            <div>
              <span className="eyebrow">LATEST NOTES</span>
              <h2>最近更新</h2>
            </div>
            <RouterLink className="button ghost" to="/blog">
              查看全部
            </RouterLink>
          </div>

          {postsQuery.isLoading ? (
            <div className="empty-state">
              <div className="loader" />
              <strong>正在整理最近更新</strong>
            </div>
          ) : posts.length ? (
            <div className="note-list">
              {posts.slice(0, 3).map((post) => (
                <RouterLink className="note-row" to={`/blog/${post.slug}`} key={post.id}>
                  <span className="note-date">
                    {formatDay(post.publishedAt || post.createdAt)}
                    <br />
                    {post.viewCount.toLocaleString("zh-CN")} VIEWS
                  </span>
                  <div>
                    <h3>{post.title}</h3>
                    <p>{post.summary || "继续阅读这篇最新记录。"}</p>
                  </div>
                  <span className="round-arrow">↗</span>
                </RouterLink>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <strong>还没有文章</strong>
              <p>第一篇内容发布后会出现在这里。</p>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
