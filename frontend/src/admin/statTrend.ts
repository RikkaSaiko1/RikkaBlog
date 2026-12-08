export type StatTrendData = {
  recent: number;
  previous: number;
};

export function getStatTrendDisplay(trend: StatTrendData | undefined) {
  if (!trend) {
    return {
      label: "—",
      className: "is-neutral",
      description: "趋势数据暂不可用",
    };
  }

  const delta = trend.recent - trend.previous;
  const label = delta > 0 ? `+${delta}` : String(delta);
  const comparison =
    delta > 0 ? `比前 7 天多 ${delta}` : delta < 0 ? `比前 7 天少 ${Math.abs(delta)}` : "与前 7 天相同";

  return {
    label,
    className: delta < 0 ? "is-down" : delta === 0 ? "is-neutral" : "",
    description: `近 7 天新增 ${trend.recent}，前 7 天新增 ${trend.previous}，${comparison}`,
  };
}
