import { memo, useEffect, useRef, useState } from "react";
import {
  PauseRounded,
  PlayArrowRounded,
  PlaylistPlayRounded,
  SkipNextRounded,
  SkipPreviousRounded,
  VolumeOffRounded,
  VolumeUpRounded,
} from "@mui/icons-material";
import { LIST_ANIM_MS, useMusicPlayer } from "./musicPlayerContext";

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

type AudioLike = Pick<HTMLAudioElement, "paused" | "play" | "pause">;

// 播放/暂停的唯一入口，一律以 audio 自身状态为准：
// 连点时 React 的 playing 还没更新，拿它判断会把「暂停」误判成「再播放」，导致暂停无效。
export function toggleAudio(audio: AudioLike | null, onError: () => void) {
  if (!audio) return;
  if (audio.paused) {
    audio.play().catch(onError);
    return;
  }
  audio.pause();
}

// 歌单上一首/下一首的环形索引
export function wrapIndex(index: number, delta: number, length: number) {
  if (length <= 0) return 0;
  return (index + delta + length) % length;
}

// 音量条默认值，也是第一次静音后「还原」的兜底。
// state 存的是 0-1（audio.volume 的标度），滑块显示时乘 100，所以这里是 10%。
export const DEFAULT_VOLUME = 0.1;

// 歌单列表里时长列的时钟格式。和进度条用的 formatClock 同源但不共用：
// 曲目时长固定从 0 起算，负数/NaN 直接兜底成 0:00，不需要 formatClock 里那套钳位。
export function trackDuration(seconds: number) {
  return formatClock(seconds);
}

// 点列表里的某一首时，要不要顺手开始播放。
// 正在放 → 立刻切过去接着放；没在放 → 只把这首选成当前曲目，不打断「暂停」的意图。
export function shouldAutoplayAfterPick(wasPlaying: boolean) {
  return wasPlaying;
}

// 切到列表里的某一首：目标索引越界说明点击发生在列表刚刷新、旧节点还没卸载的瞬间，
// 返回 null 让调用方直接忽略这次点击，避免把 index 设成越界值导致曲目变 undefined。
export function resolvePickIndex(target: number, length: number) {
  if (target < 0 || target >= length) return null;
  return target;
}

// 点音量图标后应该变成多少：有声音就静音，静音中就还原到静音前的值。
// last 没记录过（一上来就是 0）时用 fallback，避免还原成 0 等于没反应。
export function muteTargetVolume(current: number, last: number, fallback: number) {
  return current > 0 ? 0 : last > 0 ? last : fallback;
}

// 拖动音量条时的「本帧要提交给 state 的值」。
// 一帧内可能来多次 input 事件：没排过帧就排一次，排过了就把最新值写进 ref，
// 让那一帧提交时读走最后落定的值——既不丢终点，也不会每事件都 setState。
export function nextVolumeCommit(pending: number | null, value: number) {
  if (pending !== null) return { pending: value, schedule: false };
  return { pending: value, schedule: true };
}

export function pendingVolumeCommit(pending: number | null, value: number) {
  return pending ?? value;
}

// 首页 Hero 右侧的播放器卡片，状态与 audio 都由 MusicPlayerProvider 持有。
// memo 是必要的：Provider 持有的是全局播放状态，current 每秒跳一次，
// 但卡片里只有进度条那一行需要更新，其余部分（封面、标题、控件）不该跟着重绘。
//
// 这个文件只在首页用到，由 HomePage 懒加载；Provider 常驻布局，见 MusicPlayerProvider.tsx。
const MusicPlayerCard = memo(function MusicPlayerCard() {
  const {
    config,
    playing,
    volume,
    setVolume,
    toggleMute,
    current,
    duration,
    seeking,
    setSeeking,
    seek,
    toggle,
    step,
    index,
    tracks,
    playlistMode,
    track,
    error,
    playlistError,
    playlistDegraded,
    playlistDegradedReason,
    playlistName,
    pick,
  } = useMusicPlayer();
  const cardRef = useRef<HTMLDivElement>(null);
  // 歌单浮层的开合状态属于这张卡片，Provider 不需要知道
  const [listOpen, setListOpen] = useState(false);
  const [listClosing, setListClosing] = useState(false);
  const [listMounted, setListMounted] = useState(false);
  // 面板入场动画是否已跑完（跑完才补大阴影，见下方 onAnimationEnd）
  const [listSettled, setListSettled] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 歌单可能有上百首（R2 音乐库 150 首），给个搜索框，否则只能一页页滚
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleTracks = normalizedQuery
    ? tracks
        .map((item, itemIndex) => ({ item, itemIndex }))
        .filter(({ item }) =>
          `${item.name} ${item.artist} ${item.album}`.toLowerCase().includes(normalizedQuery),
        )
    : tracks.map((item, itemIndex) => ({ item, itemIndex }));

  // 展开/收起歌单浮层。展开：立刻挂载并标记 open（CSS 跑入场动画）。
  // 收起：先清掉 open 让 CSS 跑退场动画，等动画结束再卸载，避免元素瞬间消失没有过渡。
  // 面板展开时算出「卡片上沿 → 视口底部」的可用高度，写进 CSS 变量。
  // 为什么不写在 CSS 里：卡片位置随视口高度和内容浮动，calc 里没有可靠的锚点；
  // 用 JS 量一次最准，且只在展开/resize 时算，不影响滚动性能。
  const syncListHeight = () => {
    const shell = cardRef.current;
    if (!shell) return;
    const top = shell.getBoundingClientRect().top;
    const available = window.innerHeight - top - 16; // 16px 底部安全间隙
    shell.style.setProperty("--list-max-height", `${Math.max(183, Math.min(available, 460))}px`);
  };

  const openList = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setListClosing(false);
    setListSettled(false);
    setListMounted(true);
    setListOpen(true);
    syncListHeight();
    // 面板有入场动画，等一帧再聚焦，否则输入框是在动画中途被拉焦点
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  const closeList = () => {
    setListOpen(false);
    setListClosing(true);
    // 关闭时清空搜索：下次打开应看到完整列表，而不是上次的筛选结果
    setQuery("");
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      setListMounted(false);
      setListClosing(false);
      closeTimerRef.current = null;
    }, LIST_ANIM_MS);
  };

  const toggleList = () => {
    // 以打开状态为准取反：闭包里的 listOpen 可能滞后于连点
    if (listOpen) closeList();
    else openList();
  };

  // 卸载时清掉未触发的收起定时器，避免对已卸载组件 setState
  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    [],
  );

  // 面板打开期间窗口尺寸变化要重算高度，否则横竖屏切换后会越出视口或留下大片空白
  useEffect(() => {
    if (!listOpen) return;
    const onResize = () => syncListHeight();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [listOpen]);

  // 浮层打开时：点卡片外、按 Esc 都关闭。用 pointerdown 而不是 click，
  // 拖选文本松手时不至于被当成「点外部」误关。
  useEffect(() => {
    if (!listOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) closeList();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeList();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [listOpen]);

  const shownCurrent = duration > 0 ? (seeking ?? current) : 0;
  const title = playlistMode ? track.name : config.title;
  const artist = playlistMode ? track.artist : config.artist;
  const cover = playlistMode ? track.cover : config.cover;
  // 封面来自第三方 CDN（网易云 p1/p2.music.126.net），随时可能 404 或断网。
  // 记下失败的 URL 而不是布尔值：切歌后 URL 变了，旧失败状态不该继续生效。
  const [failedCover, setFailedCover] = useState("");
  const coverOk = Boolean(cover) && cover !== failedCover;
  // 只在歌单模式下、且确实有曲目时才给出「查看歌单」入口，单曲模式点了没意义
  const canList = playlistMode && tracks.length > 0;
  // 面板挂着时（含收起动画）才走浮层渲染
  const listVisible = canList && listMounted;

  return (
    <div className={`music-player-shell${listOpen ? " is-list-open" : ""}`} ref={cardRef}>
      <aside className="music-player" aria-label="音乐播放器">
        <div className="music-player-top">
          <div className="music-player-cover" aria-hidden={coverOk ? undefined : true}>
            {coverOk ? (
              <img
                src={cover}
                alt=""
                loading="lazy"
                decoding="async"
                // 破图比没有图更难看：加载失败就退回音符占位
                onError={() => setFailedCover(cover)}
              />
            ) : (
              <span>♪</span>
            )}
          </div>
          <div className="music-player-meta">
            <span className="eyebrow">{playlistMode ? `PLAYLIST · ${index + 1}/${tracks.length}` : "NOW PLAYING"}</span>
            <strong title={title}>{title || "未命名曲目"}</strong>
            {/* 专辑名只进 title 提示而不占一行：R2 库里专辑名常比艺术家名还长，
                放进小字会把「歌手」挤掉，反而看不清是谁唱的。 */}
            <small title={playlistMode && track.album ? `${artist} · ${track.album}` : artist}>
              {artist || "未知艺术家"}
            </small>
          </div>
          {canList && (
            <button
              type="button"
              className="music-player-list-toggle"
              aria-label={listOpen ? "收起歌单" : "查看歌单"}
              aria-expanded={listOpen}
              onClick={toggleList}
            >
              <PlaylistPlayRounded fontSize="inherit" />
            </button>
          )}
        </div>

        <div className="music-player-progress">
          <span className="music-player-time">{formatClock(shownCurrent)}</span>
          <input
            type="range"
            className="music-player-seek"
            min={0}
            max={duration || 0}
            step={0.1}
            value={shownCurrent}
            aria-label="播放进度"
            disabled={!duration}
            onChange={(event) => setSeeking(Number(event.target.value))}
            onMouseUp={() => {
              if (seeking !== null) seek(seeking);
              setSeeking(null);
            }}
            onTouchEnd={() => {
              if (seeking !== null) seek(seeking);
              setSeeking(null);
            }}
            onBlur={() => {
              if (seeking !== null) seek(seeking);
              setSeeking(null);
            }}
          />
          <span className="music-player-time">{formatClock(duration)}</span>
        </div>

        <div className="music-player-controls">
          {playlistMode && (
            <button type="button" className="music-player-skip" aria-label="上一首" onClick={() => step(-1)}>
              <SkipPreviousRounded fontSize="inherit" />
            </button>
          )}
          <button
            type="button"
            className="music-player-toggle"
            aria-label={playing ? "暂停" : "播放"}
            aria-pressed={playing}
            onClick={toggle}
          >
            {/* 两个图标常驻 DOM、靠 CSS 切换显隐：换组件要卸载/重挂整棵 SVG，
                在 backdrop-filter 祖先里会闪出一层未裁剪的模糊矩形。 */}
            <PlayArrowRounded className="music-player-toggle-play" fontSize="inherit" />
            <PauseRounded className="music-player-toggle-pause" fontSize="inherit" />
          </button>
          {playlistMode && (
            <button type="button" className="music-player-skip" aria-label="下一首" onClick={() => step(1)}>
              <SkipNextRounded fontSize="inherit" />
            </button>
          )}
          <div className="music-player-volume">
            <button
              type="button"
              className="music-player-mute"
              aria-label={volume > 0 ? "静音" : "取消静音"}
              aria-pressed={volume === 0}
              onClick={toggleMute}
            >
              {/* 两个图标都常驻 DOM，只用 CSS 切换显隐：切组件等于卸载/重挂一棵 SVG，
                  连点时频繁重建节点，在 Electron 里同样会触发闪影。 */}
              <VolumeUpRounded className="music-player-mute-on" fontSize="inherit" />
              <VolumeOffRounded className="music-player-mute-off" fontSize="inherit" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(volume * 100)}
              aria-label="音量"
              /* 滑块按 0-100 的百分比刻度走（拖起来更跟手），audio.volume 要的是 0-1 */
              onChange={(event) => setVolume(Number(event.target.value) / 100)}
            />
          </div>
        </div>
        {playlistError && !playlistMode && <p className="music-player-error">歌单加载失败，已回退单曲</p>}
        {/* 兜底数据提示：接口被风控时仍能播上次的歌单，明确告知这是缓存，避免误以为实时同步 */}
        {playlistDegraded && !playlistError && (
          <p className="music-player-error music-player-error-degraded" title={playlistDegradedReason}>
            歌单接口暂时不可用，正在播放上次缓存的歌单
          </p>
        )}
        {error && <p className="music-player-error">{error}</p>}
      </aside>

      {/* 歌单浮层放在卡片外层：卡片自身 overflow:hidden 会裁掉它，
          挂到 shell 上以后既不被裁，也不参与卡片布局、不撑高左栏。 */}
      {listVisible && (
        <div
          className={`music-player-list${listClosing ? " is-closing" : ""}${listSettled ? " is-settled" : ""}`}
          role="dialog"
          aria-label="当前歌单"
          /* 入场动画跑完才把大阴影加回来（is-settled）：动画期间不加阴影，
             否则 clip-path 会裁着阴影一起揭开，看起来像光晕从四周扑进来。 */
          onAnimationEnd={(event) => {
            if (event.animationName === "music-player-list-in") setListSettled(true);
          }}
        >
          <p className="music-player-list-head">
            <span className="eyebrow" title={playlistName}>
              {playlistName || "歌单"}
            </span>
            <button type="button" className="music-player-list-close" aria-label="关闭歌单" onClick={closeList}>
              ✕
            </button>
          </p>
          <div className="music-player-list-search">
            <input
              ref={searchRef}
              type="text"
              value={query}
              placeholder="搜索歌名 / 歌手 / 专辑"
              aria-label="搜索曲目"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // Esc 先清搜索词，再按一次才关面板，避免搜到一半整块被关掉
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {normalizedQuery && (
              <span className="music-player-list-count">
                {visibleTracks.length}/{tracks.length}
              </span>
            )}
          </div>
          <ol className="music-player-list-items">
            {visibleTracks.length === 0 && <li className="music-player-list-empty">没有匹配的曲目</li>}
            {visibleTracks.map(({ item, itemIndex }) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`music-player-list-item${itemIndex === index ? " is-current" : ""}`}
                  aria-current={itemIndex === index ? "true" : undefined}
                  title={`${item.name} - ${item.artist}`}
                  onClick={() => {
                    pick(itemIndex);
                    closeList();
                  }}
                >
                  <span className="music-player-list-index">{itemIndex === index ? "♪" : itemIndex + 1}</span>
                  <span className="music-player-list-thumb" aria-hidden="true">
                    {item.cover ? <img src={item.cover} alt="" loading="lazy" decoding="async" /> : null}
                  </span>
                  <span className="music-player-list-name">{item.name || "未命名曲目"}</span>
                  <span className="music-player-list-artist">{item.artist || "未知艺术家"}</span>
                  <span className="music-player-list-duration">{trackDuration(item.duration)}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
});

export default function MusicPlayer() {
  return <MusicPlayerCard />;
}
