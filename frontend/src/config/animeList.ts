// 追番记录的类型定义与状态文案。
//
// 数据存在数据库（anime_entries 表），在后台 /admin#anime 增删改，
// 前台 /anime 通过 GET /api/anime 读取。这里只放类型，不放实际列表。
//
// 字段说明：
//   title     番剧名
//   season    季度，如 "2024 春"
//   airDate   Bangumi 原始播出日期（YYYY-MM-DD），有值时前台优先显示它
//   status    watching 在追 / completed 已看完 / paused 搁置 / planned 想看
//   watched   已看集数（null = 还没开始）
//   total     总集数（null = 连载中未知，进度退化成「第 N 话」）
//   ratingX10 十分制 ×10 的整数（92 = 9.2），null = 未评分
//   scoreX10  Bangumi 全站均分 ×10，null = 没有均分
//   cover     封面图 URL（留空时用标题首字 + 哈希配色占位）

export type AnimeStatus = "watching" | "completed" | "paused" | "planned" | "dropped";

// 前台 /anime 读取的条目形状。数据现在来自数据库（后台 /admin#anime 可增删改），
// 这个文件只保留类型定义与状态文案，不再存放实际番剧列表。
export type AnimeEntry = {
  id: string;
  title: string;
  season: string | null;
  // Bangumi 原始播出日期（YYYY-MM-DD）；前台优先显示它，比 season 精确
  airDate?: string | null;
  status: AnimeStatus;
  watched: number | null;
  total: number | null;
  // 十分制 ×10 的整数（92 = 9.2 分）；null 表示未评分
  ratingX10: number | null;
  // Bangumi 全站均分 ×10（62 = 6.2 分）；null 表示没有均分
  scoreX10?: number | null;
  note: string | null;
  cover: string | null;
  // Bangumi 条目 ID；有值说明这条来自 bgm.tv，前台会给标题挂外链
  bangumiId?: number | null;
  sortOrder: number;
};

export const ANIME_STATUS_LABEL: Record<AnimeStatus, string> = {
  watching: "在追",
  completed: "已看完",
  paused: "搁置",
  planned: "想看",
  dropped: "抛弃",
};
