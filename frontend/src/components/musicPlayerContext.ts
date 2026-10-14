import { createContext, useContext } from "react";
import type { NeteaseTrack } from "../services/content";
import type { SiteConfig } from "../config/siteConfig";

export type MusicPlayerState = {
  config: SiteConfig["musicConfig"];
  playing: boolean;
  volume: number;
  setVolume: (value: number) => void;
  toggleMute: () => void;
  current: number;
  duration: number;
  seeking: number | null;
  setSeeking: (value: number | null) => void;
  seek: (value: number) => void;
  toggle: () => void;
  step: (delta: number) => void;
  index: number;
  tracks: NeteaseTrack[];
  playlistMode: boolean;
  track: NeteaseTrack;
  error: string;
  playlistError: boolean;
  // true = 实时接口全部失败，当前歌单是兜底缓存数据（歌单列表仍可正常播放）
  playlistDegraded: boolean;
  playlistDegradedReason: string;
  // 歌单名（浮层标题用），单曲模式下为空
  playlistName: string;
  // 歌单列表是否展开（点卡片上的「歌单」按钮切换）
  listOpen: boolean;
  // 收起动画进行中：面板仍挂在 DOM 上，只是加 is-closing 类跑退场动画
  listClosing: boolean;
  closeList: () => void;
  toggleList: () => void;
  // 直接跳转到歌单中的第几首（点列表项用）
  pick: (target: number) => void;
};

// 歌单浮层收起的退场动画时长（毫秒），必须与 prototype.css 里 music-player-list-out
// 的 animation-duration 一致：收起时用它定时卸载面板，太短会把动画掐断。
export const LIST_ANIM_MS = 240;

// 播放器状态单独放一个模块：卡片按需加载（首页才需要），而 Provider 常驻在布局里。
// 两者共用这一份 Context，否则懒加载出来的卡片拿不到 Provider 的值。
export const MusicPlayerContext = createContext<MusicPlayerState | null>(null);

export function useMusicPlayer() {
  const state = useContext(MusicPlayerContext);
  if (!state) throw new Error("useMusicPlayer 必须在 MusicPlayerProvider 内使用");
  return state;
}
