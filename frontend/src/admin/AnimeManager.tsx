import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItemButton, ListItemText, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { CloudUploadRounded, DeleteOutlineRounded, EditRounded } from "@mui/icons-material";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, type AdminAnime, type AdminBangumiSearchItem, type AnimeStatusValue } from "./adminApi";
import { canStepBack, stepAnimeProgress } from "./animeProgress";
import { AdminToolbar, FieldSelect, StateBlock, StatusChip } from "./AdminPrimitives";

// 站点主题的二次确认弹窗（替代 window.confirm，避免系统弹窗破坏风格）
type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
};

function ConfirmDialog({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  return (
    <Dialog open={request !== null} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{request?.title ?? ""}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ whiteSpace: "pre-line", lineHeight: 1.8 }}>
          {request?.description ?? ""}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="contained"
          color={request?.danger ? "error" : "primary"}
          onClick={() => {
            onClose();
            request?.onConfirm();
          }}
        >
          {request?.confirmLabel ?? "确认"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const STATUS_OPTIONS: Array<{ value: AnimeStatusValue; label: string }> = [
  { value: "watching", label: "在追" },
  { value: "completed", label: "已看完" },
  { value: "paused", label: "搁置" },
  { value: "planned", label: "想看" },
  { value: "dropped", label: "抛弃" },
];

const STATUS_LABEL: Record<AnimeStatusValue, string> = {
  watching: "在追",
  completed: "已看完",
  paused: "搁置",
  planned: "想看",
  dropped: "抛弃",
};

type AnimeForm = {
  title: string;
  // Bangumi 原始播出日期（YYYY-MM-DD）：前台优先显示这个，留空则显示季度
  airDate: string;
  status: AnimeStatusValue;
  // 用字符串存表单值：空串表示未填，提交时再转 null，
  // 这样用户清空输入框时不会变成 0。
  watched: string;
  total: string;
  rating: string;
  note: string;
  cover: string;
  // Bangumi 条目 ID：留空表示手动录入；填了之后前台会挂 bgm.tv 外链
  bangumiId: string;
  // 类型标签（逗号分隔展示，存储为数组 JSON）
  tags: string[];
  // 条目简介
  summary: string;
};

const emptyForm: AnimeForm = {
  title: "",
  airDate: "",
  status: "planned",
  watched: "",
  total: "",
  rating: "",
  note: "",
  cover: "",
  bangumiId: "",
  tags: [],
  summary: "",
};

function fromAnime(item?: AdminAnime): AnimeForm {
  if (!item) return emptyForm;
  return {
    title: item.title,
    airDate: item.airDate ?? "",
    status: item.status,
    watched: item.watched === null ? "" : String(item.watched),
    total: item.total === null ? "" : String(item.total),
    // 存的是 ×10 的整数，显示时还原成 9.2
    rating: item.ratingX10 === null ? "" : (item.ratingX10 / 10).toFixed(1),
    note: item.note ?? "",
    cover: item.cover ?? "",
    bangumiId: item.bangumiId === null ? "" : String(item.bangumiId),
    tags: item.tags ?? [],
    summary: item.summary ?? "",
  };
}

// 空串 → null，非数字 → null（不静默变成 0）
function toIntOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function toPayload(form: AnimeForm) {
  const ratingValue = form.rating.trim();
  const rating = ratingValue ? Number(ratingValue) : null;
  return {
    title: form.title.trim(),
    // 季度列由播出日期自动派生；日期为空时保留原值不动（payload 里不带 season 字段即不更新）
    airDate: form.airDate.trim() || null,
    status: form.status,
    watched: toIntOrNull(form.watched),
    total: toIntOrNull(form.total),
    // 9.2 → 92；超出 0-10 的输入夹到边界，避免脏数据
    ratingX10: rating === null || !Number.isFinite(rating) ? null : Math.round(Math.min(10, Math.max(0, rating)) * 10),
    note: form.note.trim() || null,
    cover: form.cover.trim() || null,
    bangumiId: toIntOrNull(form.bangumiId),
    tags: form.tags,
    summary: form.summary.trim() || null,
  };
}

// 放送日期 → 「2023 秋」这种季度标签，跟后端 seasonFromDate 保持一致
function seasonFromDate(date: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(date.trim());
  if (!match) return "";
  const month = Number(match[2]);
  const season = month <= 3 ? "冬" : month <= 6 ? "春" : month <= 9 ? "夏" : "秋";
  return `${match[1]} ${season}`;
}

function progressLabel(item: AdminAnime) {
  if (item.status === "completed") return "已看完";
  if (item.watched === null && item.total === null) return "—";
  if (item.total === null) return `第 ${item.watched ?? 0} 话`;
  return `${item.watched ?? 0} / ${item.total}`;
}

export function AnimeManager() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdminAnime | null>(null);
  const [form, setForm] = useState<AnimeForm>(emptyForm);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [searchOpen, setSearchOpen] = useState(false);
  // create = 从 Bangumi 挑选后新建记录；link = 把已有记录的 bangumiId 指向选中条目
  const [searchMode, setSearchMode] = useState<"create" | "link">("create");
  const [searchKeyword, setSearchKeyword] = useState("");
  const [searchResults, setSearchResults] = useState<AdminBangumiSearchItem[]>([]);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);

  const query = useQuery({ queryKey: ["admin", "anime"], queryFn: adminApi.anime });

  // 状态切换做成行内操作：追番最常改的就是「看到第几集、看完了没」，
  // 每次都开弹窗改太累。这两个 mutation 共用同一份缓存失效逻辑。
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["admin", "anime"] });
  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof adminApi.updateAnime>[1] }) =>
      adminApi.updateAnime(id, body),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof Error ? err.message : "保存失败"),
  });
  const createMutation = useMutation({
    mutationFn: adminApi.createAnime,
    onSuccess: async () => {
      await invalidate();
      setOpen(false);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "创建失败"),
  });
  const deleteMutation = useMutation({
    mutationFn: adminApi.deleteAnime,
    onSuccess: (result) => {
      invalidate();
      // 前台 /anime 用的是独立的 ["anime"] 缓存，删除后一并失效
      queryClient.invalidateQueries({ queryKey: ["anime"] });
      setNotice(result.bgmCancelled ? "已删除，并取消了 bgm.tv 上的收藏" : "已删除");
    },
    onError: (err) => setError(err instanceof Error ? err.message : "删除失败"),
  });

  // 全量同步：成功后刷新列表，并把「新建 / 更新」数量报给用户
  const syncMutation = useMutation({
    mutationFn: adminApi.syncBangumi,
    onSuccess: async (result) => {
      await invalidate();
      // 前台 /anime 用的是独立的 ["anime"] 缓存，同步后一并失效
      await queryClient.invalidateQueries({ queryKey: ["anime"] });
      setNotice(
        `同步完成：新增 ${result.created} 部，更新 ${result.updated} 部` +
          (result.removed > 0 ? `，删除 ${result.removed} 部（bgm 已删除）` : "") +
          `，共 ${result.total} 部`,
      );
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Bangumi 同步失败"),
  });

  // 全量上传：把本地所有关联了 Bangumi 的记录推回去。
  // 会真实覆盖用户在 bgm.tv 上的收藏，所以入口处必须二次确认。
  const pushAllMutation = useMutation({
    mutationFn: adminApi.pushAllAnimeToBangumi,
    onSuccess: (result) => {
      const parts = [`成功 ${result.pushed} 部`];
      if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 部（未关联 Bangumi）`);
      if (result.failed > 0) {
        const detail = result.errors
          .slice(0, 3)
          .map((item) => `${item.title}：${item.message}`)
          .join("；");
        setError(`上传完成，但有 ${result.failed} 部失败 —— ${detail}${result.errors.length > 3 ? "…" : ""}`);
      } else {
        setNotice(`上传完成：${parts.join("，")}`);
      }
    },
    onError: (err) => setError(err instanceof Error ? err.message : "上传到 Bangumi 失败"),
  });

  const pushAllToBangumi = () => {
    setError("");
    setNotice("");
    const linked = items.filter((item) => item.bangumiId !== null).length;
    const unlinked = items.length - linked;
    if (linked === 0) {
      setError("还没有任何关联 Bangumi 的番剧，先同步或从 Bangumi 添加");
      return;
    }
    const skippedHint = unlinked > 0 ? `\n另有 ${unlinked} 部未关联 Bangumi，会被跳过。` : "";
    setConfirmRequest({
      title: "上传到 Bangumi",
      description: `把本地全部 ${linked} 部番剧上传到 Bangumi？\n\n会写入每部的状态、评分、吐槽到 bgm.tv，并按其进度重算已看集数。${skippedHint}\n这会直接覆盖你在 bgm.tv 上对应的收藏记录。`,
      confirmLabel: "上传",
      onConfirm: () => pushAllMutation.mutate(),
    });
  };

  const syncFromBangumi = () => {
    setError("");
    setNotice("");
    setConfirmRequest({
      title: "同步 Bangumi 收藏",
      description: "从 Bangumi 同步全部收藏？已有的记录会按进度更新，手动录入的不受影响。",
      confirmLabel: "同步",
      onConfirm: () => syncMutation.mutate(),
    });
  };

  const searchMutation = useMutation({
    mutationFn: adminApi.searchBangumi,
    onSuccess: (result) => setSearchResults(result.items),
    onError: (err) => setError(err instanceof Error ? err.message : "Bangumi 搜索失败"),
  });

  // 推送单条到 Bangumi：会真实改写用户在 bgm.tv 上的收藏，所以调用前必须二次确认
  const pushMutation = useMutation({
    mutationFn: adminApi.pushAnimeToBangumi,
    onSuccess: (result) => {
      const parts = ["收藏状态"];
      if (result.collection.rate !== undefined) parts.push(`评分 ${result.collection.rate} 分`);
      if (result.episodes > 0) parts.push(`进度第 ${result.episodes} 集`);
      setNotice(`已推送到 Bangumi：${parts.join(" / ")}`);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "推送到 Bangumi 失败"),
  });

  const pushToBangumi = (item: AdminAnime) => {
    setError("");
    setNotice("");
    const target = item.bangumiId === null ? "" : `（bgm.tv #${item.bangumiId}）`;
    const progress = item.watched ? `，进度第 ${item.watched} 集` : "";
    setConfirmRequest({
      title: "推送到 Bangumi",
      description: `把「${item.title}」${target}推送到 Bangumi？\n\n会写入：状态「${STATUS_LABEL[item.status]}」${progress}\n这会直接修改你在 bgm.tv 上的收藏记录。`,
      confirmLabel: "推送",
      onConfirm: () => pushMutation.mutate(item.id),
    });
  };

  // 选中搜索结果（create / link 通用）：只把选中条目的 ID 和元信息填进表单，点「保存」才落库。
  // create 模式（从「添加」进来）选中后紧接着弹出编辑窗，让用户补状态和进度再保存。
  const applySearchResultToForm = (item: AdminBangumiSearchItem) => {
    setForm((prev) => ({
      ...prev,
      title: prev.title.trim() || item.nameCn || item.name,
      bangumiId: String(item.id),
      // 只补空字段，不覆盖用户已经手填的内容
      total: prev.total.trim() || (item.eps === null ? "" : String(item.eps)),
      cover: prev.cover.trim() || item.cover || "",
      airDate: prev.airDate.trim() || item.airDate,
      tags: prev.tags.length > 0 ? prev.tags : item.tags,
      summary: prev.summary.trim() || item.summary,
    }));
    setSearchOpen(false);    setSearchResults([]);
    setSearchKeyword("");
    if (searchMode === "create") {
      setError("");
      setOpen(true);
    } else {
      setNotice(`已填入「${item.nameCn || item.name}」的信息，点「保存」完成添加`);
    }
  };

  // 关联模式：只把选中条目的 ID / 元信息写进表单，保存时由 PATCH 落到当前这条记录
  const pickSearchResult = (item: AdminBangumiSearchItem) => applySearchResultToForm(item);

  const items = query.data?.items ?? [];
  const [statusFilter, setStatusFilter] = useState<AnimeStatusValue | "all">("all");
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (!keyword) return true;
      return `${item.title} ${item.season ?? ""} ${item.note ?? ""}`.toLowerCase().includes(keyword);
    });
  }, [items, search, statusFilter]);

  const statusCounts = useMemo(() => {
    const counts = new Map<AnimeStatusValue | "all", number>();
    counts.set("all", items.length);
    for (const item of items) counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
    return counts;
  }, [items]);

  // 「＋ 新增番剧」直接进 Bangumi 搜索：番剧的标题/集数/封面/放送日期
  // 手动收集太费劲，先搜到条目再由后端补齐元信息。
  const openBangumiSearch = (mode: "create" | "link") => {
    setSearchMode(mode);
    setSearchOpen(true);
    setSearchResults([]);
    setSearchKeyword(mode === "create" ? "" : form.title);
  };

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setError("");
    // 添加入口直接进 Bangumi 搜索；选中条目后再弹出编辑窗补状态和进度
    openBangumiSearch("create");
  };

  const openEdit = (item: AdminAnime) => {
    setEditing(item);
    setForm(fromAnime(item));
    setError("");
    setOpen(true);
  };

  const submit = () => {
    setError("");
    if (!form.title.trim()) {
      setError("番剧名不能为空");
      return;
    }
    const body = toPayload(form);
    if (editing) updateMutation.mutate({ id: editing.id, body }, { onSuccess: () => setOpen(false) });
    else createMutation.mutate(body);
  };

  // 行内「+1 集」：到总集数就自动标记为已看完，省一次手动改状态
  const bumpWatched = (item: AdminAnime) => {
    const body = stepAnimeProgress(item, 1);
    if (body) updateMutation.mutate({ id: item.id, body });
  };

  // 行内「-1 集」：回退进度。已看完的先退回到在追，退到 0 集就回到「想看」，
  // 这样误标看完、或点多了 +1 都能原地改回来。
  const dropWatched = (item: AdminAnime) => {
    const body = stepAnimeProgress(item, -1);
    if (body) updateMutation.mutate({ id: item.id, body });
  };

  return (
    <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h6">追番记录</Typography>
          <Typography variant="body2" color="text.secondary">
            共 {items.length} 部，前台 /anime 页直接读取这里的数据
          </Typography>
        </Box>
      </Stack>

      <AdminToolbar
        search={search}
        onSearch={setSearch}
        onRefresh={() => query.refetch()}
        onCreate={openCreate}
        createLabel="添加"
        extraActions={
          <>
            <button
              className="button ghost"
              type="button"
              onClick={pushAllToBangumi}
              disabled={pushAllMutation.isPending || syncMutation.isPending}
            >
              {pushAllMutation.isPending ? "↑ 上传中…" : "↑ 上传"}
            </button>
            <button
              className="button ghost"
              type="button"
              onClick={syncFromBangumi}
              disabled={pushAllMutation.isPending || syncMutation.isPending}
            >
              {syncMutation.isPending ? "↓ 同步中…" : "↓ 同步"}
            </button>
          </>
        }
      />
      <div className="anime-filters">
        {([{ key: "all" as const, label: "全部" }, ...STATUS_OPTIONS.map((o) => ({ key: o.value, label: o.label }))]).map(
          (item) => (
            <button
              key={item.key}
              type="button"
              className={`anime-filter${statusFilter === item.key ? " is-active" : ""}`}
              onClick={() => setStatusFilter(item.key)}
            >
              {item.label}
              <span className="anime-filter-count">{statusCounts.get(item.key) ?? 0}</span>
            </button>
          ),
        )}
      </div>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError("")}>
          {error}
        </Alert>
      )}
      {notice && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice("")}>
          {notice}
        </Alert>
      )}

      <StateBlock loading={query.isLoading} error={query.error} empty={!query.isLoading && filtered.length === 0} />

      {filtered.length > 0 && (
        <div className="anime-table-responsive">
          <Paper variant="outlined" className="anime-table-paper">
            <Table size="small" className="admin-anime-table">
              <TableHead>
                <TableRow>
                  <TableCell className="anime-col-title">番剧</TableCell>
                  <TableCell className="anime-col-season">季度</TableCell>
                  <TableCell className="anime-col-status">状态</TableCell>
                  <TableCell className="anime-col-progress">进度</TableCell>
                  <TableCell className="anime-col-rating">评分</TableCell>
                  <TableCell className="anime-col-sort">排序</TableCell>
                  <TableCell align="right" className="anime-col-actions">操作</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filtered.map((item) => (
                  <TableRow key={item.id} hover className="anime-table-row">
                    <TableCell className="anime-col-title">
                      <span className="anime-card-label">番剧</span>
                      <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                        <Typography variant="body2" fontWeight={600}>
                          {item.title}
                        </Typography>
                        {item.note && (
                          <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 320 }}>
                            {item.note}
                          </Typography>
                        )}
                      </Stack>
                    </TableCell>
                    <TableCell className="anime-col-season">
                      <span className="anime-card-label">季度</span>
                      {item.airDate || item.season || "—"}
                    </TableCell>
                    <TableCell className="anime-col-status">
                      <span className="anime-card-label">状态</span>
                      <StatusChip status={STATUS_LABEL[item.status]} />
                    </TableCell>
                    <TableCell className="anime-col-progress">
                      <span className="anime-card-label">进度</span>
                      {progressLabel(item)}
                    </TableCell>
                    <TableCell className="anime-col-rating">
                      <span className="anime-card-label">评分</span>
                      {item.ratingX10 === null ? "—" : (item.ratingX10 / 10).toFixed(1)}
                    </TableCell>
                    <TableCell className="anime-col-sort">
                      <span className="anime-card-label">排序</span>
                      {item.sortOrder}
                    </TableCell>
                    <TableCell align="right" className="anime-col-actions">
                      <span className="anime-card-label">操作</span>
                      <Stack direction="row" spacing={0.5} justifyContent="flex-end" className="anime-row-actions">
                        <Button
                          size="small"
                          variant="text"
                          disabled={!canStepBack(item) || updateMutation.isPending}
                          onClick={() => dropWatched(item)}
                          title="退回到上一集"
                        >
                          −1 集
                        </Button>
                        <Button
                          size="small"
                          variant="text"
                          disabled={item.status === "completed" || updateMutation.isPending}
                          onClick={() => bumpWatched(item)}
                          title="看到下一集"
                        >
                          +1 集
                        </Button>
                        <Button
                          size="small"
                          variant="text"
                          startIcon={
                            pushMutation.isPending && pushMutation.variables === item.id ? (
                              <CircularProgress size={14} />
                            ) : (
                              <CloudUploadRounded fontSize="small" />
                            )
                          }
                          disabled={item.bangumiId === null || pushMutation.isPending}
                          onClick={() => pushToBangumi(item)}
                          title={item.bangumiId === null ? "未关联 Bangumi 条目，无法推送" : "把状态、评分、进度写到 bgm.tv"}
                        >
                          推送
                        </Button>
                        <Button size="small" variant="text" startIcon={<EditRounded fontSize="small" />} onClick={() => openEdit(item)}>
                          编辑
                        </Button>
                        <Button
                          size="small"
                          variant="text"
                          color="error"
                          startIcon={<DeleteOutlineRounded fontSize="small" />}
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            setConfirmRequest({
                              title: "删除番剧",
                              description:
                                item.bangumiId !== null
                                  ? `删除「${item.title}」？\n\n同时会取消 bgm.tv #${item.bangumiId} 上的收藏（不可撤销）。`
                                  : `删除「${item.title}」？此操作不可撤销。`,
                              confirmLabel: "删除",
                              danger: true,
                              onConfirm: () => deleteMutation.mutate(item.id),
                            });
                          }}
                        >
                          删除
                        </Button>
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Paper>
        </div>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{editing ? "编辑番剧" : "新增番剧"}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {/* 封面预览置顶：URL 来自搜索结果或同步，无需手填 */}
            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  flex: "0 0 auto",
                  width: 180,
                  height: 252,
                  borderRadius: 1.5,
                  overflow: "hidden",
                  bgcolor: "action.hover",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 800,
                  fontSize: 40,
                  color: "text.secondary",
                }}
              >
                {form.cover ? (
                  <Box
                    component="img"
                    src={form.cover}
                    alt="封面预览"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    onError={(event) => {
                      const target = event.currentTarget;
                      target.style.display = "none";
                      if (target.parentElement) target.parentElement.textContent = form.title.slice(0, 1) || "?";
                    }}
                  />
                ) : (
                  form.title.slice(0, 1) || "?"
                )}
              </Box>
              <Stack spacing={1} sx={{ flex: 1, minWidth: 0, alignSelf: "stretch" }}>
                <TextField
                  label="番剧名"
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                  required
                  fullWidth
                  autoFocus
                />
                {form.summary.trim() && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{
                      lineHeight: 1.6,
                      flex: 1,
                      minHeight: 0,
                      overflowY: "auto",
                      // 与左侧封面同高对齐：封面 252px - 番剧名输入框(56) - 间距(8)
                      maxHeight: 188,
                    }}
                  >
                    {form.summary}
                  </Typography>
                )}
              </Stack>
            </Stack>
            <TextField
              label="标签"
              value={form.tags.join(" ")}
              onChange={(event) => setForm({ ...form, tags: event.target.value.split(/\s+/).filter(Boolean) })}
              fullWidth
              helperText="空格分隔，来自 Bangumi 条目，可自由增删"
            />
            {/* 播出时间 + 状态同一行，各 240 对齐 */}
            <Stack direction="row" spacing={2}>
              <TextField
                label="播出时间"
                placeholder="2024-04-07"
                value={form.airDate}
                onChange={(event) => setForm({ ...form, airDate: event.target.value })}
                sx={{ flex: 1 }}
                helperText={seasonFromDate(form.airDate) ? `前台显示该日期（${seasonFromDate(form.airDate)}）` : "留空则显示季度"}
              />
              <Box sx={{ width: 160, flexShrink: 0 }}>
                <FieldSelect
                  value={form.status}
                  options={STATUS_OPTIONS}
                  onChange={(value: AnimeStatusValue) => setForm({ ...form, status: value })}
                  aria-label="观看状态"
                />
              </Box>
            </Stack>
            <Stack direction="row" spacing={2}>
              <TextField
                label="已看集数"
                type="number"
                value={form.watched}
                onChange={(event) => setForm({ ...form, watched: event.target.value })}
                fullWidth
                helperText="留空表示还没开始；总集数由 Bangumi 自动填充"
              />
              <TextField
                label="评分"
                type="number"
                value={form.rating}
                onChange={(event) => setForm({ ...form, rating: event.target.value })}
                fullWidth
                inputProps={{ step: 0.1, min: 0, max: 10 }}
                helperText="10 分制"
              />
            </Stack>
            <TextField
              label="吐槽"
              value={form.note}
              onChange={(event) => setForm({ ...form, note: event.target.value })}
              fullWidth
              multiline
              minRows={2}
              helperText="显示在追番详情弹窗的「吐槽」里"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button variant="contained" onClick={submit} disabled={createMutation.isPending || updateMutation.isPending}>
            {createMutation.isPending || updateMutation.isPending ? <CircularProgress size={18} /> : "保存"}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={searchOpen} onClose={() => setSearchOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>{searchMode === "link" ? "关联 Bangumi 条目" : "从 Bangumi 添加番剧"}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Typography variant="body2" color="text.secondary">
              {searchMode === "link"
                ? "选中后只会把 Bangumi ID、集数、封面和放送月份填进表单，已有内容不会被覆盖。"
                : "选中条目后会直接用 bgm.tv 的信息建记录，标题、集数、封面、放送季度都不用自己填，之后补状态和进度即可。"}
            </Typography>
            <Stack direction="row" spacing={1}>
              <TextField
                label="关键词"
                value={searchKeyword}
                onChange={(event) => setSearchKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && searchKeyword.trim()) searchMutation.mutate(searchKeyword.trim());
                }}
                fullWidth
                autoFocus
                placeholder="输入番剧名，回车搜索"
              />
              <Button
                variant="contained"
                onClick={() => searchKeyword.trim() && searchMutation.mutate(searchKeyword.trim())}
                disabled={searchMutation.isPending || !searchKeyword.trim()}
                sx={{ whiteSpace: "nowrap" }}
              >
                {searchMutation.isPending ? <CircularProgress size={18} /> : "搜索"}
              </Button>
            </Stack>

            {searchMutation.isPending && (
              <Typography variant="body2" color="text.secondary">
                正在查询 bgm.tv…
              </Typography>
            )}

            {searchMutation.isSuccess && searchResults.length === 0 && (
              <Typography variant="body2" color="text.secondary">
                没有找到匹配的番剧，换个关键词试试（用日文原名通常更准）。
              </Typography>
            )}

            {searchResults.length > 0 && (
              <Paper variant="outlined" sx={{ maxHeight: 400, overflow: "auto" }}>
                <List dense disablePadding>
                  {searchResults.map((item) => (
                    <ListItemButton
                      key={item.id}
                      onClick={() => pickSearchResult(item)}
                      sx={{ alignItems: "flex-start", gap: 2, py: 1.5 }}
                    >
                      <Box
                        sx={{
                          flex: "0 0 auto",
                          width: 64,
                          height: 88,
                          borderRadius: 1,
                          overflow: "hidden",
                          bgcolor: "action.hover",
                        }}
                      >
                        {item.cover && (
                          <Box
                            component="img"
                            src={item.cover}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                          />
                        )}
                      </Box>
                      <ListItemText
                        primary={item.nameCn || item.name}
                        secondary={
                          <>
                            <Box component="span" sx={{ display: "block", mt: 0.25 }}>
                              {[
                                item.nameCn ? item.name : null,
                                item.airDate || null,
                                item.eps === null ? null : `共 ${item.eps} 集`,
                                item.platform || null,
                                item.score === null ? null : `★ ${item.score.toFixed(1)}`,
                                `bgm #${item.id}`,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </Box>
                            {item.summary && (
                              <Box
                                component="span"
                                sx={{
                                  display: "-webkit-box",
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: "vertical",
                                  overflow: "hidden",
                                  mt: 0.5,
                                  lineHeight: 1.5,
                                }}
                              >
                                {item.summary}
                              </Box>
                            )}
                            {item.tags.length > 0 && (
                              <Box component="span" sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 1 }}>
                                {item.tags.map((tag) => (
                                  <Box
                                    key={tag}
                                    component="span"
                                    sx={{
                                      px: 0.75,
                                      py: 0.25,
                                      borderRadius: 999,
                                      border: "1px solid",
                                      borderColor: "divider",
                                      fontSize: 10,
                                      fontWeight: 700,
                                    }}
                                  >
                                    {tag}
                                  </Box>
                                ))}
                              </Box>
                            )}
                          </>
                        }
                        primaryTypographyProps={{ fontWeight: 600 }}
                        secondaryTypographyProps={{ component: "div", sx: { mt: 0.25 } }}
                      />
                    </ListItemButton>
                  ))}
                </List>
              </Paper>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSearchOpen(false)}>关闭</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
    </Box>
  );
}
