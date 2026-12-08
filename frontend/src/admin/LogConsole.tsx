import { useEffect, useMemo, useRef, useState } from "react";

// ── 后台日志控制台 ────────────────────────────────────────────────────────────
// 表格化的操作记录 / AI 后台在「详情 / 请求文本 / AI 返回」这类长内容上只能靠单行省略 + 悬浮窗展示，
// 换成终端控制台后：一条日志一条记录，长文本按真实换行整段铺开（pre-wrap，绝不被截断），
// 新日志追加在底部并自动跟随滚动——也就是参考原型里那个
// 「黑底 / 等宽 / 按级别着色 / 右上角操作区」的日志终端的样子。
// 操作记录与 AI 后台共用同一个组件，两个页面天然就是同一套观感与交互。

/** 一条日志的正文：可以是一段文本，也可以是「主行 + 后续缩进行」（如请求/返回全文） */
type LogConsoleBodyEntry = { label?: string; text: string };

export type LogConsoleLine = {
  /** 唯一 key（用日志 id） */
  id: string;
  /** ISO 时间串，控制台取本地时间显示成 [HH:MM:SS] */
  at: string;
  /** 时间戳之后的主行内容（操作人 / 模块 / 动作等） */
  head: React.ReactNode;
  /** 主行尾部的补充信息（对象、耗时等），颜色更暗 */
  tail?: React.ReactNode;
  /** 多行明细：完整保留换行，逐行渲染（AI 的请求/返回文本、审核理由） */
  body?: LogConsoleBodyEntry[];
  /** 失败时整条染成警告色 */
  danger?: boolean;
};

export type LogConsoleProps = {
  lines: LogConsoleLine[];
  /** 状态栏左侧文案 */
  countLabel?: string;
  /** 右侧操作区（刷新 / 实时刷新开关 / 筛选） */
  actions?: React.ReactNode;
  /** No-results copy for this log view. */
  emptyMessage?: string;
};

function pad(value: number) {
  return value < 10 ? `0${value}` : String(value);
}

function clockTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function LineBody({ body }: { body: LogConsoleBodyEntry[] }) {
  return (
    <div className="log-console-body">
      {body.map((entry, index) => {
        const key = `${entry.label ?? ""}-${index}`;
        const label = entry.label && <span className="log-console-body-label">{entry.label}</span>;

        return (
          <div className="log-console-body-entry" key={key}>
            {label}
            {/* pre-wrap + break-all：长文本（含无空格 URL/JSON）也不会横向溢出 */}
            <span className="log-console-body-text">{entry.text}</span>
          </div>
        );
      })}
    </div>
  );
}

/** 判断是不是倒序（新→旧）：接口通常按时间倒序返回，这里识别后翻转成「旧→新」 */
function needsFlip(lines: LogConsoleLine[]) {
  if (lines.length < 2) return false;
  const first = Date.parse(lines[0].at);
  const last = Date.parse(lines[lines.length - 1].at);
  if (Number.isNaN(first) || Number.isNaN(last)) return false;
  return first > last;
}

export function LogConsole({ lines, countLabel, actions, emptyMessage = "暂无日志" }: LogConsoleProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState(true);
  const ordered = useMemo(() => (needsFlip(lines) ? [...lines].reverse() : lines), [lines]);
  const snapshot = useMemo(
    () => `${ordered[0]?.id ?? ""}/${ordered[ordered.length - 1]?.id ?? ""}/${ordered.length}`,
    [ordered],
  );

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    // 新数据追加/替换后，只有用户还停在底部时才自动跟随，否则会把人正在看的日志拽走
    if (!pinned) return;
    node.scrollTop = node.scrollHeight;
    // 故意不依赖 snapshot：数据变化本身就会触发这里的重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, pinned]);

  // 用户手动滚上去即脱离吸附；滚回底部（含 mobile 的惯性停留）重新吸附
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      setPinned(distance < 24);
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="log-console">
      <div className="log-console-bar">
        <span className="log-console-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="log-console-title">LOG CONSOLE</span>
        {countLabel && <span className="log-console-count">{countLabel}</span>}
        <span className="log-console-spacer" />
        {actions && <span className="log-console-actions">{actions}</span>}
      </div>
      <div className="log-console-screen" ref={scrollRef}>
        {ordered.length === 0 ? (
          <p className="log-console-empty">{emptyMessage}</p>
        ) : (
          ordered.map((line) => (
            <div className={`log-console-line${line.danger ? " danger" : ""}`} key={line.id}>
              <span className="log-console-time">[{clockTime(line.at)}]</span>
              <span className="log-console-main">
                {line.head}
                {line.tail && <span className="log-console-tail"> · {line.tail}</span>}
              </span>
              {line.body && line.body.length > 0 && <LineBody body={line.body} />}
            </div>
          ))
        )}
      </div>
      {!pinned && ordered.length > 0 && (
        <button
          className="button ghost log-console-jump"
          type="button"
          onClick={() => {
            setPinned(true);
            const node = scrollRef.current;
            if (node) node.scrollTop = node.scrollHeight;
          }}
        >
          ↓ 回到底部
        </button>
      )}
    </div>
  );
}
