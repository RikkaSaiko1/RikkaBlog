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
  // 类型标签（JSON 数组，来自 Bangumi），null/空数组表示没有
  tags?: string[] | null;
  // 条目简介（来自 Bangumi），详情弹窗里展示
  summary?: string | null;
  // Bangumi 条目 ID；有值说明这条来自 bgm.tv，详情弹窗里给一个外链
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

// 详情弹窗里的「吐槽」：来自 Bangumi 短评（next.bgm.tv 的 p1 接口），
// 由 GET /api/anime/:bangumiId/comments 实时拉取，不落库。
export type AnimeComment = {
  id: number;
  nickname: string;
  avatar: string | null;
  // 十分制整数；null 表示这条吐槽没打分
  rate: number | null;
  comment: string;
  updatedAt: string | null;
};

export type AnimeCommentResponse = {
  // Bangumi 上的吐槽总数，用于「共 N 条」提示
  total: number;
  comments: AnimeComment[];
  // 还有没有更早的吐槽；配合 nextOffset 做滚动续拉
  hasMore: boolean;
  // 下一页起点（Bangumi 原始列表 offset，不是过滤后的条数）
  nextOffset: number;
};

// 详情弹窗里的「锐评」：站内用户评论，落在 comments 表
// （target_type = "anime"，target_slug 存 bangumiId）。
// 未登录可查看，登录后可发表。
export type AnimeReview = {
  id: string;
  content: string;
  createdAt: string;
  user: {
    id: string;
    username: string;
    avatarUrl: string | null;
  };
};
