import type { AnimeStatusValue } from "./adminApi";

// 进度加减只关心这三个字段，其余字段原样留在表单里
export type AnimeProgressInput = {
  status: AnimeStatusValue;
  watched: number | null;
  total: number | null;
};

export type AnimeProgressPatch = {
  watched: number | null;
  status: AnimeStatusValue;
};

/**
 * 计算点一次「+1 集 / -1 集」后要提交的字段。
 * 返回 null 表示这次操作不需要改任何东西（例如已看完还想 +1）。
 *
 * 约定：
 * - watched 为 0 时统一存 null，和「还没开始看」保持一致，前台会显示「待补」
 * - 集数退到 0 就回到「想看」，这样加错了能原路退回
 * - 已看完的条目 watched 可能是 null（只改了状态），回退时按总集数算
 */
export function stepAnimeProgress(item: AnimeProgressInput, delta: 1 | -1): AnimeProgressPatch | null {
  if (delta === 1) {
    if (item.status === "completed") return null;
    const next = (item.watched ?? 0) + 1;
    const reachedEnd = item.total !== null && next >= item.total;
    return {
      watched: item.total !== null ? Math.min(next, item.total) : next,
      status: reachedEnd ? "completed" : "watching",
    };
  }

  const base = item.status === "completed" ? (item.total ?? item.watched ?? 1) : (item.watched ?? 0);
  const next = Math.max(0, base - 1);
  // 本来就没进度、也不是已看完，退不动
  if (next === 0 && item.status === "planned" && item.watched === null) return null;
  if (next === 0) {
    // 只把「在追 / 已看完」退回「想看」，搁置和抛弃保留原状态，别悄悄改掉用户的选择
    const reset = item.status === "watching" || item.status === "completed";
    return { watched: null, status: reset ? "planned" : item.status };
  }
  // 从「已看完」退回来必须先改成在追，否则前台仍按满格显示
  return { watched: next, status: item.status === "completed" ? "watching" : item.status };
}

/** 还有进度可以退吗 */
export function canStepBack(item: AnimeProgressInput) {
  return item.status === "completed" || (item.watched ?? 0) > 0;
}
