import { useEffect, useLayoutEffect, useRef, useState } from "react";

// 大表格的「可视区分页」：不滚动整页，而是按表格在视口中的实际可用高度算出每页能放多少行，
// 超出部分用「上一页 / 页码输入 / 下一页」翻页（与筛选下拉 MenuPagination 同一套交互）。
//
// 计算完全自测量：拿「表格自身」当参照物，挂载后就能量到 表头高度 / 行高 / 分页条高度，
// 于是「视口高度 - 表格在文档中的位置 - 表头 - 分页条」就是本页能放的行数，
// 不依赖写死的行高常量（不同表格字号、padding、可展开行都会让行高不一样）。
const TABLE_HEADER_HEIGHT = 34; // 表头量不到时的保守值
const PAGINATION_BAR_HEIGHT = 46; // 分页条量不到时的保守值
const TABLE_PAGER_GAP_FALLBACK = 12; // 表格底到分页条顶的间距量不到时的保守值
const TABLE_TOP_FALLBACK = 320; // 表格还没挂载时，粗略估计它离文档顶部多远
const MIN_PAGE_SIZE = 5; // 再小的窗口也至少渲染几行，避免只剩一行或空表格
const MIN_TIGHT_PAGE_SIZE = 1; // 极矮视口连 MIN 行都放不下时压到 1 行（宁少几行也不滚动整页）
const MAX_PAGE_SIZE = 200; // 与后端 limit 上限保持一致
// 后台几张表格统一的行高规格：所有列都 nowrap / 单行，行高只由字号与 padding 决定，
// 于是「每页多少行」也能统一（否则同样的行高会因某页恰好有带展开按钮的行而多 4px，
// 算出来的每页行数就比别人少一页 —— 操作记录 16 行 vs AI 后台 14 行）。
// 各表格自行传这个常量给 useTablePageSize 的 rowHeightOverride，不再依赖当前数据的实测行高。
export const ADMIN_TABLE_ROW_HEIGHT = 53;
export const DEFAULT_TABLE_ROW_HEIGHT = 50; // 量不到首行时的估值（.admin-main 表格 padding 14px + 11px 字号）

// 根据表格在文档中的位置，算出「这一页渲染多少行」：
// 可用高度 = 视口高度 - 表格顶部偏移 - 表头 - 分页条 - 尾部留白
// 用「滚动到页面最顶部时表格的位置」当基准，这样用户滚动页面不会让行数越算越多（又变回滚动加载）。
// trailingSpacing：表格下方到页面内容底部的固定留白（如 .admin-main 的 padding-bottom），
// 以 px 计；它放不了表格，必须从可用高度里扣掉。
export function rowsPerPageForViewport(
  tableTop: number,
  viewportHeight: number,
  rowHeight = DEFAULT_TABLE_ROW_HEIGHT,
  headerHeight = TABLE_HEADER_HEIGHT,
  pagerHeight = PAGINATION_BAR_HEIGHT,
  trailingSpacing = 0,
) {
  const available = viewportHeight - tableTop - headerHeight - pagerHeight - trailingSpacing;
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.floor(available / Math.max(1, rowHeight))));
}

// 首帧估值：表格还没渲染出来时先给个大概值，等测量完成立刻校正，避免先闪一版「每页 5 行」。
export function initialPageSizeGuess(rowHeight = DEFAULT_TABLE_ROW_HEIGHT) {
  if (typeof window === "undefined") return MIN_PAGE_SIZE;
  return rowsPerPageForViewport(TABLE_TOP_FALLBACK, window.innerHeight, rowHeight);
}

// 取一列行高的最大值：表格里常有「详情」列的文字会因为长度不同换行，行高并不一致
// （实测 66 / 81 两种）。用中位数会把高行当成少数派，算出的每页行数一渲染就超出
// 容器，整页又冒出滚动条。取最大值 —— 假设每行都是最高的那种，算出来才永不溢出。
function medianRowHeight(rows: Element[]) {
  const heights = rows.map((row) => row.getBoundingClientRect().height).filter((height) => height > 0);
  if (heights.length === 0) return 0;
  return Math.max(...heights);
}

export function largestObservedRowHeight(previousHeight: number, measuredHeight: number) {
  return Math.max(previousHeight, measuredHeight);
}

// 把视口高度换算成每页行数。行高、表头、分页条都按实际渲染结果测量；
// revision（一般是当前页数据条数）变化时重新测量 —— 首帧没数据、表格 DOM 还不存在，
// 必须靠它触发一次「数据到了再测」，否则永远停在初始估值。
// 同时直接观察表格元素本身：数据从 0 条变成 N 条时容器高度会跳变，比 revision 更可靠。
export function useTablePageSize(
  hostRef: React.RefObject<HTMLElement | null>,
  revision: number | string = 0,
  pagerRef?: React.RefObject<HTMLElement | null>,
  rowHeightOverride?: number,
) {
  const [pageSize, setPageSize] = useState(() => initialPageSizeGuess());
  const rowHeightMeasurement = useRef<{ width: number; revision: number | string; height: number }>({
    width: 0,
    revision,
    height: 0,
  });

  // 同步读取布局并计算；返回 null 表示还没数据可测（保持当前估值）
  const compute = () => {
    const host = hostRef.current;
    if (!host) return null;
    const rect = host.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) return null; // 隐藏（display:none）时不更新
    // 用「页面滚到最顶时表格区域的位置」当基准：用户滚动页面不会让行数越算越多（又变回滚动加载）。
    // 实测：拿实时 rect.top 算会在点击「下一页」把表格滚进视口后从 12 行跳到 16 行。
    const top = rect.top + window.scrollY;

    const table = host.querySelector("table");
    const rows = table ? Array.from(table.querySelectorAll("tbody tr")) : [];
    if (!table || rows.length === 0) return null; // 数据还没到，等 revision 变化再测

    // 翻页只换了一组记录；同一布局内保留见过的最高行，避免短页抬高页大小后又跳回长页形成更新循环。
    const measuredRowHeight = medianRowHeight(rows) || DEFAULT_TABLE_ROW_HEIGHT;
    const width = Math.round(rect.width);
    const previousMeasurement = rowHeightMeasurement.current;
    const layoutChanged = previousMeasurement.width !== width || previousMeasurement.revision !== revision;
    const rowHeight =
      rowHeightOverride ??
      largestObservedRowHeight(layoutChanged ? 0 : previousMeasurement.height, measuredRowHeight);
    rowHeightMeasurement.current = { width, revision, height: rowHeight };

    // 「非行开销」逐项实测量，绝不从「容器高度 − 行数×行高」反推： 
    // 行高并不都一样（可展开文案、两行 Typography），反推会把「行高差异的累计偏差」
    // 也算进开销，行数越多偏差越大 → 算出的行数变少 → 偏差又变小 → 行数弹回去，
    // 每页行数就会在两个值之间反复跳（14 → 15 → 14 …）。直接量出来的每一项
    // 都与行数无关，结果才是收敛的。
    const headRow = table.querySelector("thead tr");
    const headerHeight = headRow ? headRow.getBoundingClientRect().height : TABLE_HEADER_HEIGHT;
    const pager = pagerRef?.current;
    const pagerHeight = pager ? pager.getBoundingClientRect().height : PAGINATION_BAR_HEIGHT;
    // 表格底 → 分页条顶：.admin-pagination 的 margin-top、Paper 边框与横向滚动条都在里面。
    // 用「Paper 包裹层」而非裸 table 的 bottom：表格被 Paper(Padding/边框) 包着，
    // 拿裸 table 算会把 Paper 的下 padding 也算进间距，gap 被高估、每页少算一行。
    const paperBox = table.closest(".MuiPaper-root") ?? table;
    const paperRect = paperBox.getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    const spacing = pager ? Math.max(0, pager.getBoundingClientRect().top - paperRect.bottom) : TABLE_PAGER_GAP_FALLBACK;
    // Paper 自己那圈 padding + 边框：表格在 Paper 里，Paper 比 table 高出来的部分
    // （实测 25px）不在 thead、行、间距、分页条任何一项里，不扣就会每页多算一行、
    // 多出来的那行把整页顶出一条滚动条。
    const paperExtra = Math.max(0, paperRect.height - tableRect.height);
    const overhead = headerHeight + pagerHeight + spacing + paperExtra; // 表头 + Paper 附加 + 表/分页条间距 + 分页条
    const trailing = bottomSpacingAbove(host);
    const rowH = Math.max(1, rowHeight);

    // 本页能放的行数 = （视口高度 − 表格的位置 − 非行开销 − 尾部留白）/ 行高。
    // 矮视口兜底：算出来不足 MIN_PAGE_SIZE 时直接接受这个更小的值（下限 MIN_TIGHT_PAGE_SIZE）。
    // 绝不能为了凑 MIN 行把「尾部留白」拿掉 —— DOM 里 .admin-main 的 padding-bottom 还在，
    // 拿掉留白算出来的行数一渲染就撑破视口，整页照样出滚动条。宁少几行也不滚动整页。
    const fitRows = Math.floor((window.innerHeight - top - overhead - trailing) / rowH);
    if (fitRows >= MIN_PAGE_SIZE) return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, fitRows));
    return Math.min(MAX_PAGE_SIZE, Math.max(MIN_TIGHT_PAGE_SIZE, fitRows));
  };

  // 沿容器链往上累加 padding-bottom / margin-bottom：表格放不下的「尾部留白」。
  // 从表格宿主出发（不是 documentElement —— 那样只能量到 html，量不到 .admin-main 的 80px）。
  // 无 break：容器被设成 100vh 很常见（.admin-main、.admin-shell 都是），用高度判断会误停。
  // 改为只累加「小于视口一半」的间距，避免把整页壳层的 padding 全算进来。
  function bottomSpacingAbove(node: HTMLElement | null): number {
    let total = 0;
    let current: HTMLElement | null = node;
    const cap = Math.max(0, (typeof window !== "undefined" ? window.innerHeight : 0) / 2);
    while (current && current !== document.body) {
      const style = getComputedStyle(current);
      const value = parseFloat(style.paddingBottom) + parseFloat(style.marginBottom);
      if (Number.isFinite(value) && value > 0) total += value;
      current = current.parentElement;
    }
    return Math.min(total, cap); // 累加完再夹紧：中途停会把后面的固定留白漏掉
  }
  // 布局阶段先测一次：数据已由 react-query 注入时不闪烁
  useLayoutEffect(() => {
    const next = compute();
    if (next != null) setPageSize((current) => (current === next ? current : next));
  });

  useEffect(() => {
    let observer: ResizeObserver | null = null;

    const measure = () => {
      const next = compute();
      if (next != null) setPageSize((current) => (current === next ? current : next));
    };

    // 观察表格容器本身：行数 0→N、行高变化、上方工具栏高度变化都能捕捉到
    const host = hostRef.current;
    if (typeof ResizeObserver !== "undefined" && host) {
      observer = new ResizeObserver(() => measure());
      observer.observe(host);
      // 表格在更外层容器里，外层高度变化（筛选栏出现/消失）也会影响位置，一并观察
      let node: HTMLElement | null = host.parentElement;
      while (node) {
        observer.observe(node);
        node = node.parentElement;
      }
    }

    // StrictMode / HMR 下首次 effect 时表格可能还没渲染，用 rAF 补一帧
    const frame = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [hostRef, revision, pagerRef]);

  return pageSize;
}

// 表格下方的分页条：上一页 / 「第 [输入] / N 页」 / 下一页
// 输入框支持回车与失焦提交，非法输入回退到当前页，超出范围自动夹紧到最后一页。
export function Pagination({
  pageSize,
  total,
  offset,
  onOffsetChange,
  prefixLabel,
}: {
  pageSize: number;
  total: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
  prefixLabel?: string;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = total === 0 ? 0 : Math.min(Math.floor(offset / pageSize), pageCount - 1);
  const [draft, setDraft] = useState("1");

  useEffect(() => {
    setDraft(String(page + 1));
  }, [page]);

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(page + 1));
      return;
    }
    const next = Math.min(Math.max(parsed, 1), pageCount) - 1;
    onOffsetChange(next * pageSize);
    setDraft(String(next + 1));
  };

  return (
    <div className="admin-pagination">
      <button
        className="button ghost"
        type="button"
        disabled={page <= 0}
        onClick={() => onOffsetChange(Math.max(0, offset - pageSize))}
      >
        上一页
      </button>
      <span className="admin-pagination-count">
        {prefixLabel ? `${prefixLabel} · ` : ""}
        {total === 0 ? "0-0 / 0" : `${offset + 1}-${Math.min(total, offset + pageSize)} / ${total}`}
      </span>
      <span className="admin-pagination-jump">
        <span>第</span>
        <input
          className="admin-pagination-input"
          value={draft}
          inputMode="numeric"
          aria-label="跳转到页"
          onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, ""))}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
        <span>/ {pageCount} 页</span>
      </span>
      <button
        className="button ghost"
        type="button"
        disabled={page >= pageCount - 1}
        onClick={() => onOffsetChange(Math.min(total, offset + pageSize))}
      >
        下一页
      </button>
    </div>
  );
}
