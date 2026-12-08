import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grow,
  MenuItem,
  MenuList,
  Paper,
  Popover,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import type { TextFieldProps } from "@mui/material";
import { useEffect, lazy, Suspense, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { adminApi } from "./adminApi";
import { ModernLoader } from "../components/Loading";

// MarkdownView 会把 remark/rehype 与 HTML 解析器整条链条拉进来（约 270KB）。
// 后台真正能看到渲染效果的地方只有「预览」，而且得先点开预览才用得上。
// 所以这里按需加载：管理器的表格、表单等常用路径不再背着这套解析器。
const MarkdownView = lazy(() =>
  import("../components/MarkdownView").then((mod) => ({ default: mod.MarkdownView })),
);

export type PublishStatus = "draft" | "published";

export function PublishStatusField({
  value,
  onChange,
  label = "状态",
  fullWidth = true,
  sx,
}: {
  value: PublishStatus;
  onChange: (value: PublishStatus) => void;
  label?: string;
  fullWidth?: boolean;
  sx?: TextFieldProps["sx"];
}) {
  return (
    <TextField
      select
      fullWidth={fullWidth}
      label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as PublishStatus)}
      sx={[{ minWidth: 140 }, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      <MenuItem value="draft">草稿</MenuItem>
      <MenuItem value="published">发布</MenuItem>
    </TextField>
  );
}

export function StatusChip({ status }: { status: string }) {
  const labels: Record<string, string> = {
    published: "已发布",
    draft: "草稿",
    enabled: "启用",
    disabled: "禁用",
    visible: "可见",
    hidden: "隐藏",
    active: "正常",
    banned: "封禁",
    admin: "管理员",
    user: "用户",
    pending: "待审核",
    // 追番状态
    "在追": "在追",
    "已看完": "已看完",
    "搁置": "搁置",
    "想看": "想看",
    "抛弃": "抛弃",
  };
  // 追番状态：在追=accent 红（与前台 /anime 角标一致）、已看完=teal 青、抛弃=紫（区别于在追的红）、搁置/想看=中性灰
  const animeWatching = ["在追"];
  const animeDropped = ["抛弃"];
  const animeCompleted = ["已看完"];
  const animeIdle = ["搁置", "想看"];
  const muted = ["draft", "disabled", "hidden", "banned", "user", ...animeIdle];
  const warning = ["pending"];
  const className = animeWatching.includes(status)
    ? "status anime-status-watching"
    : animeDropped.includes(status)
      ? "status anime-status-dropped"
      : animeCompleted.includes(status)
        ? "status anime-status-completed"
        : warning.includes(status)
          ? "status warn"
          : muted.includes(status)
            ? "status draft anime-status-idle"
            : "status";
  return <span className={className}>{labels[status] ?? status}</span>;
}

export function AdminToolbar({
  search,
  onSearch,
  onRefresh,
  onCreate,
  createLabel = "新建",
  extraActions,
}: {
  search: string;
  onSearch: (value: string) => void;
  onRefresh?: () => void;
  onCreate?: () => void;
  createLabel?: string;
  // 额外操作按钮，渲染在「刷新」左边。上传/同步这类工具栏级别的动作放这里，
  // 免得每个管理器自己拼一套工具栏。
  extraActions?: ReactNode;
}) {
  return (
    <>
      <div className="toolbar admin-toolbar">
        <label className="search-field">
          <span>⌕</span>
          <input
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            aria-label="搜索内容"
            placeholder="搜索内容…"
          />
        </label>
        <div className="toolbar-group">
          {extraActions}
          {onRefresh && (
            <button className="button ghost" type="button" onClick={onRefresh}>↻ 刷新</button>
          )}
          {onCreate && (
            <button className="button primary" type="button" onClick={onCreate}>＋ {createLabel}</button>
          )}
        </div>
      </div>
    </>
  );
}

// 后台筛选下拉：外观对齐 .button ghost（同高、同圆角、同毛玻璃描边）。
// 与 MUI Select 不同，这里不用原生滚动，而是「按可用高度算出每页显示几项」，
// 底部用「上一页 / 页码输入 / 下一页」翻页，选项很多时也不再出现滚动条。
export type SelectOption<T extends string> = { value: T | ""; label: string };

const ITEM_HEIGHT = 40; // 单个选项行高（含 padding）
const MENU_FOOTER_HEIGHT = 52; // 底部分页条高度
const MENU_MAX_HEIGHT = 320; // 菜单内容区（列表 + 分页条）的最大高度

// 根据菜单最大高度和分页条高度，算出每页能完整显示多少项（至少 1 项）
function itemsPerPageFor(maxHeight: number, itemHeight: number, footerHeight: number) {
  return Math.max(1, Math.floor((maxHeight - footerHeight) / itemHeight));
}

// 下拉菜单的分页状态：把 options 按每页数量切片，并提供跳页/翻页操作
function usePagedOptions<T extends string>(options: SelectOption<T>[], perPage: number, open: boolean) {
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(options.length / perPage));
  // 每次打开菜单都从第一页开始；选项数变化导致页数变少时，把越界的页码收回来
  useEffect(() => {
    if (open) setPage(0);
  }, [open]);
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount - 1));
  }, [pageCount]);
  const pageItems = useMemo(
    () => options.slice(page * perPage, page * perPage + perPage),
    [options, page, perPage],
  );
  return { page, setPage, pageCount, pageItems };
}

// 底部分页条：上一页 / 「第 n / N 页」输入框 / 下一页
function MenuPagination({
  page,
  pageCount,
  onPageChange,
  dense,
}: {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  dense?: boolean;
}) {
  const [draft, setDraft] = useState(String(page + 1));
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
    onPageChange(next);
    setDraft(String(next + 1));
  };
  const btnSx = {
    minWidth: 0,
    px: 1,
    py: 0.25,
    fontSize: 12,
    lineHeight: 1.6,
    textTransform: "none",
  } as const;
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 0.75,
        px: 1.25,
        py: 0.75,
        borderTop: "1px solid rgb(255 255 255 / 8%)",
      }}
    >
      <Button size="small" variant="text" disabled={page <= 0} onClick={() => onPageChange(page - 1)} sx={btnSx}>
        上一页
      </Button>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, fontSize: 12, color: "text.secondary", whiteSpace: "nowrap" }}>
        <Box component="span">第</Box>
        <Box
          component="input"
          value={draft}
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value.replace(/[^\d]/g, ""))}
          onBlur={commit}
          onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
            // 阻止冒泡，避免输入页码时触发菜单的按键定位/关闭逻辑
            event.stopPropagation();
            if (event.key === "Enter") commit();
          }}
          inputMode="numeric"
          aria-label="跳转到页"
          sx={{
            width: dense ? 28 : 32,
            height: 24,
            textAlign: "center",
            fontSize: 12,
            color: "inherit",
            bgcolor: "rgb(255 255 255 / 6%)",
            border: "1px solid rgb(255 255 255 / 14%)",
            borderRadius: "6px",
            outline: "none",
            "&:focus": { borderColor: "rgb(137 149 255 / 55%)" },
          }}
        />
        <Box component="span">/ {pageCount} 页</Box>
      </Box>
      <Button size="small" variant="text" disabled={page >= pageCount - 1} onClick={() => onPageChange(page + 1)} sx={btnSx}>
        下一页 ›
      </Button>
    </Box>
  );
}

// 通用分页下拉：受控的触发按钮 + Popover 菜单（列表 + 分页条）
function PagedSelect<T extends string>({
  value,
  onChange,
  options,
  label,
  id,
  fullWidth,
  triggerSx,
  dense,
}: {
  value: T | "";
  onChange: (value: T | "") => void;
  options: SelectOption<T>[];
  label: string;
  id?: string;
  fullWidth?: boolean;
  triggerSx?: TextFieldProps["sx"];
  dense?: boolean;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const perPage = itemsPerPageFor(MENU_MAX_HEIGHT, ITEM_HEIGHT, MENU_FOOTER_HEIGHT);
  const { page, setPage, pageCount, pageItems } = usePagedOptions(options, perPage, open);
  const selectedLabel = options.find((option) => option.value === value)?.label ?? label;
  const hasPaging = pageCount > 1;

  const pick = (next: T | "") => {
    onChange(next);
    setOpen(false);
  };

  return (
    <Box sx={fullWidth ? { width: "100%" } : { display: "inline-flex" }}>
      <Box
        id={id}
        ref={anchorRef}
        component="button"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        sx={[
          {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            color: "inherit",
            cursor: "pointer",
            transition: "border-color 140ms ease, box-shadow 140ms ease",
          },
          ...(Array.isArray(triggerSx) ? triggerSx : [triggerSx]),
        ]}
      >
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {selectedLabel}
        </Box>
        <Box component="span" aria-hidden sx={{ color: "var(--muted)", fontSize: 10, lineHeight: 1, flexShrink: 0 }}>
          {open ? "▲" : "▼"}
        </Box>
      </Box>
      <Popover
        open={open}
        anchorEl={anchorRef.current}
        onClose={() => setOpen(false)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        transitionDuration={{ enter: 180, exit: 140 }}
        slotProps={{
          paper: {
            sx: {
              mt: 0.5,
              minWidth: anchorRef.current?.offsetWidth,
              borderRadius: dense ? "11px" : "12px",
              maxHeight: MENU_MAX_HEIGHT,
              overflow: "hidden",
            },
          },
        }}
      >
        <MenuList role="listbox" sx={{ py: 0.5, maxHeight: MENU_MAX_HEIGHT - MENU_FOOTER_HEIGHT, overflow: "hidden" }}>
          {pageItems.map((option) => {
            const active = option.value === value;
            return (
              <MenuItem
                key={option.value}
                role="option"
                aria-selected={active}
                selected={active}
                onClick={() => pick(option.value)}
                sx={{ minHeight: ITEM_HEIGHT, fontSize: dense ? 14 : 14.5 }}
              >
                {option.label}
              </MenuItem>
            );
          })}
        </MenuList>
        {hasPaging && <MenuPagination page={page} pageCount={pageCount} onPageChange={setPage} dense={dense} />}
      </Popover>
    </Box>
  );
}

export function FilterSelect<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T | "";
  onChange: (value: T | "") => void;
  options: SelectOption<T>[];
  label: string;
}) {
  return (
    <PagedSelect
      value={value}
      onChange={onChange}
      options={options}
      label={label}
      triggerSx={{
        minWidth: 112,
        height: 44,
        padding: "0 17px",
        borderRadius: "13px",
        backgroundColor: "rgba(255, 255, 255, 0.07)",
        backdropFilter: "blur(14px)",
        fontWeight: 800,
        fontSize: 14,
        color: "inherit",
        border: "1px solid var(--line)",
      }}
    />
  );
}

// 设置页 .field 内的下拉：与文字输入框同高、同圆角、同毛玻璃描边，铺满字段宽度
export function FieldSelect<T extends string>({
  value,
  onChange,
  options,
  id,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  id?: string;
}) {
  return (
    <PagedSelect
      id={id}
      value={value}
      onChange={(next) => onChange(next as T)}
      options={options as SelectOption<T>[]}
      label={options.find((option) => option.value === value)?.label ?? ""}
      fullWidth
      dense
      triggerSx={{
        minWidth: 0,
        width: "100%",
        height: 46,
        padding: "0 12px",
        borderRadius: "11px",
        fontSize: 14,
        color: "inherit",
        backgroundColor: "transparent",
        appearance: "none",
        border: "1px solid var(--line)",
        "&:focus-visible": { borderColor: "rgb(137 149 255 / 55%)", boxShadow: "0 0 0 3px rgb(121 133 255 / 10%)" },
      }}
    />
  );
}

export function StateBlock({ loading, error, empty }: { loading?: boolean; error?: unknown; empty?: boolean }) {
  if (loading) {
    return (
      <div className="admin-state-block">
        <ModernLoader size={48} />
      </div>
    );
  }
  if (error)
    return (
      <div className="admin-state-block error" role="alert">
        {error instanceof Error ? error.message : "加载失败"}
      </div>
    );
  if (empty)
    return (
      <div className="empty-state">
        <b>⌕</b>
        <strong>没有找到匹配的数据</strong>
        <span>试试更换关键词或状态筛选。</span>
      </div>
    );
  return null;
}

export function MarkdownEditor({
  label,
  value,
  onChange,
  minRows = 10,
  extraPreviewImages,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  minRows?: number;
  /** 预览时附加渲染的图片 URL（如瞬间的独立图片字段），正文之外也能在预览中确认效果 */
  extraPreviewImages?: string[];
}) {
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // 拦截剪贴板图片：上传到 R2 后把返回的 URL 以 Markdown 语法插入光标位置
  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) images.push(file);
      }
    }
    if (images.length === 0) return;
    event.preventDefault();
    setUploadingCount((count) => count + images.length);
    void Promise.all(
      images.map(async (file) => {
        const { url } = await adminApi.uploadImage(file);
        return { name: file.name || `pasted-${Date.now()}`, url };
      }),
    )
      .then((readings) => {
        const ta = textareaRef.current;
        const insertText = readings.map((r) => `![${r.name}](${r.url})`).join("\n\n");
        if (ta && typeof ta.selectionStart === "number") {
          const start = ta.selectionStart;
          const end = ta.selectionEnd;
          const before = value.slice(0, start);
          const after = value.slice(end);
          const merged = `${before}${insertText}${after}`;
          onChange(merged);
          requestAnimationFrame(() => {
            ta.selectionStart = ta.selectionEnd = start + insertText.length;
          });
        } else {
          onChange(`${value}${value.endsWith("\n") ? "" : "\n\n"}${insertText}`);
        }
        setUploadError(null);
      })
      .catch((error) => {
        setUploadError(error instanceof Error ? error.message : "图片上传失败");
      })
      .finally(() => {
        setUploadingCount(0);
      });
  };
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
          {label}
        </Typography>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={mode}
          onChange={(_, value) => value && setMode(value)}
          sx={{
            "& .MuiToggleButton-root": {
              px: 2,
              py: 0.5,
              borderRadius: 1.5,
              border: "none",
              "&.Mui-selected": {
                bgcolor: "primary.main",
                color: "primary.contrastText",
                "&:hover": {
                  bgcolor: "primary.dark",
                },
              },
            },
            bgcolor: (theme) => alpha(theme.palette.divider, 0.5),
            p: 0.5,
            borderRadius: 2,
          }}
        >
          <ToggleButton value="edit">编辑</ToggleButton>
          <ToggleButton value="preview">预览</ToggleButton>
        </ToggleButtonGroup>
        <Stack direction="row" spacing={1} alignItems="center">
          {uploadingCount > 0 && (
            <Typography variant="caption" color="text.secondary">
              正在上传 {uploadingCount} 张图片…
            </Typography>
          )}
          {uploadError && (
            <Typography variant="caption" color="error">
              {uploadError}
            </Typography>
          )}
        </Stack>
      </Stack>
      {mode === "edit" ? (
        <TextField
          multiline
          minRows={minRows}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          fullWidth
          inputRef={textareaRef}
          onPaste={handlePaste}
          placeholder="支持直接粘贴剪贴板图片，自动嵌入 Markdown"
          InputProps={{ sx: { borderRadius: 2, fontFamily: "monospace", fontSize: "0.9rem" } }}
        />
      ) : (
        <Paper
          elevation={0}
          sx={{
            p: 3,
            minHeight: 220,
            borderRadius: 2,
            border: 1,
            borderColor: "divider",
            bgcolor: (theme) => alpha(theme.palette.background.default, 0.5),
          }}
        >
          {(extraPreviewImages?.length ?? 0) > 0 && (
            <Suspense fallback={<ModernLoader />}>
              <MarkdownView
                content={[value, ...extraPreviewImages!.map((url) => `![](${url})`)].join("\n\n")}
              />
            </Suspense>
          )}
          {(extraPreviewImages?.length ?? 0) === 0 && (
            <Suspense fallback={<ModernLoader />}>
              <MarkdownView content={value || "暂无内容"} />
            </Suspense>
          )}
        </Paper>
      )}
    </Stack>
  );
}

export function EntityDialog({
  open,
  title,
  children,
  saving,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  saving?: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="md"
      PaperProps={{
        sx: {
          borderRadius: "22px",
          backgroundImage: "none",
        },
      }}
    >
      <DialogTitle sx={{ fontWeight: 800, px: 3, py: 2.5, letterSpacing: "-0.01em" }}>{title}</DialogTitle>
      <DialogContent dividers sx={{ p: 3, borderColor: "divider" }}>
        {children}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2, bgcolor: (theme) => alpha(theme.palette.background.default, 0.5) }}>
        <Button onClick={onClose} sx={{ color: "text.secondary", fontWeight: 600 }}>
          取消
        </Button>
        <Button variant="contained" onClick={onSave} disabled={saving} disableElevation sx={{ borderRadius: 2, px: 3 }}>
          {saving ? "保存中..." : "保存"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
