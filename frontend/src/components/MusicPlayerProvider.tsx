import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NeteasePlaylist } from "../services/content";
import { contentApi } from "../services/content";
import { useSiteConfig } from "../context/SiteConfigProvider";
import { r2Tracks } from "../config/r2MusicLibrary";
import { MusicPlayerContext } from "./musicPlayerContext";

const DEFAULT_VOLUME = 0.1;

function toggleAudio(audio: HTMLAudioElement | null, onBlocked: () => void) {
  if (!audio) return;
  if (audio.paused) {
    audio.play().catch(onBlocked);
  } else {
    audio.pause();
  }
}

function wrapIndex(current: number, delta: number, length: number) {
  if (length <= 0) return 0;
  return (current + delta + length) % length;
}

// 音乐播放器：原生 <audio> + 玻璃拟态卡片。
// 两种音源：填了网易云歌单 id 就播放歌单（带上一首/下一首与自动续播），否则播放配置里的单曲。
// audio 元素挂在布局层的 Provider 上，切路由不卸载，音乐才能跨页面继续放。
//
// 卡片本体（含 MUI 图标等依赖）按需加载，见 MusicPlayer.tsx；这里只保留常驻布局所需的
// Provider 与 audio 元素，避免每个路由都被播放器 UI 的依赖撑大首屏。
export function MusicPlayerProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const isAdminRoute = location.pathname.startsWith("/admin");
  const config = useSiteConfig().musicConfig;
  const queryClient = useQueryClient();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  // 静音前的音量。存 ref 而不是 state：它只用来还原，不该出现在渲染里。
  const lastVolumeRef = useRef(DEFAULT_VOLUME);
  const [error, setError] = useState("");
  const [seeking, setSeeking] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const refreshAttemptRef = useRef<{ playlistId: string; attempted: boolean }>({ playlistId: "", attempted: false });
  const retryAfterRefreshRef = useRef(false);
  const refreshNoticeRef = useRef("");
  const playbackIntentRef = useRef(false);
  // R2 模式下连续加载失败的次数，用来避免「整库都坏」时无限切歌
  const r2FailureStreakRef = useRef(0);

  const playlistId = config.playlistId.trim();
  // R2 音乐库优先：网易云在 Cloudflare 出口被风控（-462）且大量曲目受区域版权限制，
  // 自建桶没有这两个问题。歌单 id 只在 source=netease 时才请求，避免无谓的外呼。
  const useR2 = config.source !== "netease" && r2Tracks.length > 0;
  const playlistQuery = useQuery<NeteasePlaylist>({
    queryKey: ["netease-playlist", playlistId],
    queryFn: () => contentApi.neteasePlaylist(playlistId),
    enabled: !useR2 && !isAdminRoute && playlistId.length > 0,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  // R2 库是本地静态清单，包装成和网易云同形状，下游播放逻辑无需分支
  const r2Library: NeteasePlaylist | null =
    useR2 && r2Tracks.length > 0
      ? { id: "r2", name: "R2 音乐库", trackCount: r2Tracks.length, tracks: r2Tracks }
      : null;
  const library = r2Library ?? playlistQuery.data;
  const tracks = library?.tracks ?? [];
  const playlistMode = tracks.length > 0;
  const track = tracks[index];
  const src = playlistMode ? track.url : config.src;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    // 连点时 React 的 playing 还没更新，会误判成「再播放」而不是暂停，
    // 所以一律以 audio 自身的播放状态为准。
    const sync = () => setPlaying(!audio.paused);
    audio.addEventListener("play", sync);
    audio.addEventListener("pause", sync);
    return () => {
      audio.removeEventListener("play", sync);
      audio.removeEventListener("pause", sync);
    };
  }, []);

  // 音量只从交互处理里直接写 audio：放在 effect 里意味着每次 state 变都要额外跑一遍，
  // 而拖动时那正是最频繁的路径。但首次挂载必须同步一次，否则 audio.volume 停在浏览器
  // 默认的 1.0（100%），而 UI 显示 10%——出现「滑块显示很小、实际声音很大」的偏差。
  // 这个 effect 依赖为空，只在挂载时执行一次，不会进入拖动的热路径。
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = DEFAULT_VOLUME;
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !src) return;
    audio.src = src;
    audio.load();
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
    const notice = refreshNoticeRef.current;
    refreshNoticeRef.current = "";
    setError(notice);

    const shouldResume = retryAfterRefreshRef.current && playbackIntentRef.current;
    retryAfterRefreshRef.current = false;
    if (shouldResume) {
      audio.play().then(
        () => setPlaying(true),
        () => {
          playbackIntentRef.current = false;
          setPlaying(false);
          setError("播放链接已更新，但自动重试失败，请手动播放");
        },
      );
    }
  }, [src]);

  // 歌单索引越界（换过歌单）时回到第一首
  useEffect(() => {
    if (playlistMode && index > tracks.length - 1) setIndex(0);
  }, [playlistMode, index, tracks.length]);

  const toggle = () => {
    const audio = audioRef.current;
    playbackIntentRef.current = Boolean(audio?.paused);
    toggleAudio(audio, () => {
      playbackIntentRef.current = false;
      setPlaying(false);
      setError("音频无法自动播放，请再点一次");
    });
  };

  // 上一首/下一首保持当前播放状态：原来在放就自动接着放新的一首。
  // 疯狂连点时旧歌的 play() 可能已经失败/中止，但只要音频本身还在播就不该被打断，
  // 所以以 audio 自身状态为准判断要不要接着放，而不是用可能滞后的 React playing。
  // 索引用函数式更新：连点两次时第二次拿到的 index 才是最新的。
  const step = (delta: number) => {
    if (!playlistMode) return;
    const wasPlaying = !audioRef.current?.paused;
    playbackIntentRef.current = wasPlaying;
    setIndex((previous) => wrapIndex(previous, delta, tracks.length));
    if (wasPlaying) {
      // 等 React 把新 src 写进 DOM、effect 里 load() 之后再 play。
      requestAnimationFrame(() => audioRef.current?.play().catch(() => undefined));
    }
  };

  const pick = (target: number) => {
    if (!playlistMode) return;
    const wasPlaying = !audioRef.current?.paused;
    playbackIntentRef.current = wasPlaying;
    setIndex(target);
    if (wasPlaying) requestAnimationFrame(() => audioRef.current?.play().catch(() => undefined));
  };

  const seek = (value: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = value;
    setCurrent(value);
  };

  const changeVolume = (value: number) => {
    const next = Math.min(1, Math.max(0, value));
    setVolume(next);
    lastVolumeRef.current = next > 0 ? next : lastVolumeRef.current;
    if (audioRef.current) audioRef.current.volume = next;
  };

  const toggleMute = () => {
    const target = volume > 0 ? 0 : lastVolumeRef.current > 0 ? lastVolumeRef.current : DEFAULT_VOLUME;
    changeVolume(target);
  };

  // 卡片自己维护歌单浮层的开合动画，状态由卡片本地持有，Provider 只透传原始数据。
  const value = {
    config,
    playing,
    volume,
    setVolume: changeVolume,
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
    playlistError: !useR2 && playlistQuery.isError,
    playlistDegraded: playlistQuery.data?.degraded ?? false,
    playlistDegradedReason: playlistQuery.data?.degradedReason ?? "",
    playlistName: library?.name ?? "",
    listOpen: false,
    listClosing: false,
    closeList: () => undefined,
    toggleList: () => undefined,
    pick,
  };

  return (
    <MusicPlayerContext.Provider value={value}>
      <audio
        ref={audioRef}
        preload="metadata"
        loop={config.loop && !playlistMode}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
        onCanPlay={() => {
          // 成功加载一首就把连续失败计数清零，否则正常切歌几次后计数会误判成「整库都坏」
          r2FailureStreakRef.current = 0;
        }}
        onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
        onEnded={() => {
          if (playlistMode) step(1);
          else {
            playbackIntentRef.current = false;
            setPlaying(false);
          }
        }}
        onError={() => {
          const audio = audioRef.current;
          // 连点下一首会中止上一首的请求并触发一次 error，但那时 src 已是新歌，
          // 这个 error 不该显示。中止不会留下 error 对象，只有真的加载失败才有。
          if (!audio?.error) return;

          const failedTrack = track;
          const mediaErrorCode = audio.error.code;
          // 只有网易云音源才需要「刷新直链」这套补救：R2 直链是静态对象，不会签名过期
          if (!useR2 && playlistMode && failedTrack && (mediaErrorCode === 2 || mediaErrorCode === 4)) {
            if (refreshAttemptRef.current.playlistId !== playlistId) {
              refreshAttemptRef.current = { playlistId, attempted: false };
            }

            if (!refreshAttemptRef.current.attempted) {
              refreshAttemptRef.current.attempted = true;
              retryAfterRefreshRef.current = false;
              refreshNoticeRef.current = "";
              setPlaying(false);
              setError("播放链接异常，正在尝试刷新");

              void contentApi
                .refreshNeteasePlaylist(playlistId)
                .then((refreshedPlaylist) => {
                  const refreshedTrack = refreshedPlaylist.tracks.find((item) => item.id === failedTrack.id);
                  if (!refreshedTrack || refreshedTrack.url === failedTrack.url) {
                    playbackIntentRef.current = false;
                    setError("刷新后播放地址仍不可用，请切换曲目");
                    return;
                  }

                  const shouldResume = playbackIntentRef.current;
                  refreshNoticeRef.current = shouldResume ? "" : "播放链接已更新，请点击播放重试";
                  retryAfterRefreshRef.current = shouldResume;
                  queryClient.setQueryData(["netease-playlist", playlistId], refreshedPlaylist);
                })
                .catch(() => {
                  playbackIntentRef.current = false;
                  retryAfterRefreshRef.current = false;
                  setError("刷新播放链接失败，请稍后重试或切换曲目");
                });
              return;
            }
          }

          playbackIntentRef.current = false;
          setPlaying(false);

          // R2 模式下跳过坏曲目：桶里若有个别对象损坏/被删，不该让整个歌单卡在同一首。
          // 连续失败计数防止「全部链接都坏」时无限切歌；成功加载一首就清零。
          if (useR2 && playlistMode) {
            if (r2FailureStreakRef.current >= tracks.length - 1) {
              setError("音乐库当前没有可播放的曲目");
              return;
            }
            r2FailureStreakRef.current += 1;
            setError("该曲目无法播放，已跳到下一首");
            setIndex((previous) => wrapIndex(previous, 1, tracks.length));
            return;
          }

          setError(playlistMode ? "该曲目无法播放，请手动切换" : "音频加载失败，请检查地址");
        }}
      />
      {children}
    </MusicPlayerContext.Provider>
  );
}
