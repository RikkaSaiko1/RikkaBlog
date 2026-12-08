import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItemButton, ListItemText, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { AddRounded, CloudUploadRounded, DeleteOutlineRounded, EditRounded, SearchRounded } from "@mui/icons-material";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, type AdminAnime, type AdminBangumiSearchItem, type AnimeStatusValue } from "./adminApi";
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
  season: string;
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
  sortOrder: string;
};

const emptyForm: AnimeForm = {
  title: "",
  season: "",
  airDate: "",
  status: "planned",
  watched: "",
  total: "",
  rating: "",
  note: "",
  cover: "",
  bangumiId: "",
  sortOrder: "0",
};

function fromAnime(item?: AdminAnime): AnimeForm {
  if (!item) return emptyForm;
  return {
    title: item.title,
    season: item.season ?? "",
    airDate: item.airDate ?? "",
    status: item.status,
    watched: item.watched === null ? "" : String(item.watched),
    total: item.total === null ? "" : String(item.total),
    // 存的是 ×10 的整数，显示时还原成 9.2
    rating: item.ratingX10 === null ? "" : (item.ratingX10 / 10).toFixed(1),
    note: item.note ?? "",
    cover: item.cover ?? "",
    bangumiId: item.bangumiId === null ? "" : String(item.bangumiId),
    sortOrder: String(item.sortOrder),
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
    season: form.season.trim() || null,
    airDate: form.airDate.trim() || null,
    status: form.status,
    watched: toIntOrNull(form.watched),
    total: toIntOrNull(form.total),
    // 9.2 → 92；超出 0-10 的输入夹到边界，避免脏数据
    ratingX10: rating === null || !Number.isFinite(rating) ? null : Math.round(Math.min(10, Math.max(0, rating)) * 10),
    note: form.note.trim() || null,
    cover: form.cover.trim() || null,
    bangumiId: toIntOrNull(form.bangumiId),
    sortOrder: toIntOrNull(form.sortOrder) ?? 0,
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
      description: `把本地全部 ${linked} 部番剧上传到 Bangumi？\n\n会写入每部的状态、评分、感想到 bgm.tv，并按其进度重算已看集数。${skippedHint}\n这会直接覆盖你在 bgm.tv 上对应的收藏记录。`,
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

  // 选中搜索结果：create 模式直接按 Bangumi ID 建一条，link 模式只把选中条目的 ID
  // 和元信息填进正在编辑的表单（不走后端，避免按 bangumiId 查不到又插一条重复记录）。
  const importMutation = useMutation({
    mutationFn: adminApi.importBangumi,
    onSuccess: async (result) => {
      await invalidate();
      setSearchOpen(false);
      setSearchResults([]);
      setSearchKeyword("");
      setNotice(result.created ? `已从 Bangumi 添加「${result.item.title}」` : `已更新「${result.item.title}」`);

      // 导入后顺手把表单填上，方便用户接着补状态和进度
      setEditing(result.item);
      setForm(fromAnime(result.item));
      setOpen(true);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "导入失败"),
  });

  // 关联模式：只把选中条目的 ID / 元信息写进表单，保存时由 PATCH 落到当前这条记录
  const linkToBangumi = (item: AdminBangumiSearchItem) => {
    setForm((prev) => ({
      ...prev,
      bangumiId: String(item.id),
      // 只补空字段，不覆盖用户已经手填的内容
      total: prev.total.trim() || (item.eps === null ? "" : String(item.eps)),
      cover: prev.cover.trim() || item.cover || "",
      airDate: prev.airDate.trim() || item.airDate,
      season: prev.season.trim() || seasonFromDate(item.airDate),
    }));
    setSearchOpen(false);
    setSearchResults([]);
    setSearchKeyword("");
    setNotice(`已关联 Bangumi 条目 #${item.id}，保存后生效`);
  };

  const pickSearchResult = (item: AdminBangumiSearchItem) => {
    if (searchMode === "link") linkToBangumi(item);
    else importMutation.mutate(item.id);
  };

  const items = query.data?.items ?? [];
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter((item) =>
      `${item.title} ${item.season ?? ""} ${item.note ?? ""}`.toLowerCase().includes(keyword),
    );
  }, [items, search]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setError("");
    setOpen(true);
  };

  // 「＋ 新增番剧」直接进 Bangumi 搜索：番剧的标题/集数/封面/放送日期
  // 手动收集太费劲，先搜到条目再由后端补齐元信息。
  const openBangumiSearch = (mode: "create" | "link") => {
    setSearchMode(mode);
    setSearchOpen(true);
    setSearchResults([]);
    setSearchKeyword(mode === "create" ? "" : form.title);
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
    if (item.status === "completed") return;
    const next = (item.watched ?? 0) + 1;
    const reachedEnd = item.total !== null && next >= item.total;
    updateMutation.mutate({
      id: item.id,
      body: {
        watched: item.total !== null ? Math.min(next, item.total) : next,
        status: reachedEnd ? "completed" : "watching",
      },
    });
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
        onCreate={() => openBangumiSearch("create")}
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
        <Paper variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>番剧</TableCell>
                <TableCell>季度</TableCell>
                <TableCell>状态</TableCell>
                <TableCell>进度</TableCell>
                <TableCell>评分</TableCell>
                <TableCell>排序</TableCell>
                <TableCell align="right">操作</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filtered.map((item) => (
                <TableRow key={item.id} hover>
                  <TableCell>
                    <Stack spacing={0.25}>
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
                  <TableCell>{item.airDate || item.season || "—"}</TableCell>
                  <TableCell>
                    <StatusChip status={STATUS_LABEL[item.status]} />
                  </TableCell>
                  <TableCell>{progressLabel(item)}</TableCell>
                  <TableCell>{item.ratingX10 === null ? "—" : (item.ratingX10 / 10).toFixed(1)}</TableCell>
                  <TableCell>{item.sortOrder}</TableCell>
                  <TableCell align="right">
                    <Stack direction="row" spacing={0.5} justifyContent="flex-end">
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
      )}

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{editing ? "编辑番剧" : "新增番剧"}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField
              label="番剧名"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              required
              fullWidth
              autoFocus
            />
            <Stack direction="row" spacing={2}>
              <TextField
                label="播出日期"
                placeholder="2024-04-07"
                value={form.airDate}
                onChange={(event) => setForm({ ...form, airDate: event.target.value })}
                fullWidth
                helperText="前台优先显示完整日期，留空则显示季度"
              />
              <TextField
                label="季度"
                placeholder="2024 春"
                value={form.season}
                onChange={(event) => setForm({ ...form, season: event.target.value })}
                fullWidth
              />
            </Stack>
            <Box sx={{ maxWidth: 240 }}>
              <FieldSelect
                value={form.status}
                options={STATUS_OPTIONS}
                onChange={(value: AnimeStatusValue) => setForm({ ...form, status: value })}
                aria-label="观看状态"
              />
            </Box>
            <Stack direction="row" spacing={2}>
              <TextField
                label="已看集数"
                type="number"
                value={form.watched}
                onChange={(event) => setForm({ ...form, watched: event.target.value })}
                fullWidth
                helperText="留空表示还没开始"
              />
              <TextField
                label="总集数"
                type="number"
                value={form.total}
                onChange={(event) => setForm({ ...form, total: event.target.value })}
                fullWidth
                helperText="连载中可留空"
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
              label="封面图 URL"
              value={form.cover}
              onChange={(event) => setForm({ ...form, cover: event.target.value })}
              fullWidth
              helperText="留空则用番剧首字 + 自动配色做占位"
            />
            <TextField
              label="一句话感想"
              value={form.note}
              onChange={(event) => setForm({ ...form, note: event.target.value })}
              fullWidth
              multiline
              minRows={2}
            />
            <Stack direction="row" spacing={2}>
              <TextField
                label="Bangumi ID"
                type="number"
                value={form.bangumiId}
                onChange={(event) => setForm({ ...form, bangumiId: event.target.value })}
                fullWidth
                helperText="留空为手动录入；填写后前台会挂 bgm.tv 外链，全量同步也会按它对齐"
              />
              <Button
                variant="outlined"
                sx={{ alignSelf: "flex-start", mt: 1, whiteSpace: "nowrap" }}
                startIcon={<SearchRounded fontSize="small" />}
                onClick={() => openBangumiSearch("link")}
              >
                按标题搜索
              </Button>
            </Stack>
            <TextField
              label="排序"
              type="number"
              value={form.sortOrder}
              onChange={(event) => setForm({ ...form, sortOrder: event.target.value })}
              sx={{ maxWidth: 160 }}
              helperText="数字小的排前面"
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

      <Dialog open={searchOpen} onClose={() => setSearchOpen(false)} maxWidth="sm" fullWidth>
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
                      disabled={importMutation.isPending}
                      onClick={() => pickSearchResult(item)}
                      sx={{ alignItems: "flex-start", gap: 1.5, py: 1 }}
                    >
                      <Box
                        sx={{
                          flex: "0 0 auto",
                          width: 44,
                          height: 62,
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
                        secondary={[
                          item.nameCn ? item.name : null,
                          item.airDate || null,
                          item.eps === null ? null : `共 ${item.eps} 集`,
                          item.platform || null,
                          item.score === null ? null : `★ ${item.score.toFixed(1)}`,
                          `bgm #${item.id}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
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
          {searchMode === "create" && (
            <Button startIcon={<AddRounded fontSize="small" />} onClick={openCreate} sx={{ mr: "auto" }}>
              手动录入
            </Button>
          )}
          <Button onClick={() => setSearchOpen(false)}>关闭</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
    </Box>
  );
}
