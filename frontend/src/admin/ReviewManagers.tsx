import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { BlockRounded, CloseRounded, DeleteRounded, ShieldRounded, VisibilityOffRounded, VisibilityRounded } from "@mui/icons-material";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { adminApi } from "./adminApi";
import type { AdminCommentItem, AdminUser, ListResponse } from "./adminApi";
import { AdminToolbar, FilterSelect, StateBlock, StatusChip } from "./AdminPrimitives";
import { useAuth } from "../hooks/useAuth";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pagination, useTablePageSize } from "./TablePagination";

const commentQueryKey = ["admin", "comments", "infinite"] as const;
type CommentTargetType = "post" | "anime";
type AdminCommentsData = InfiniteData<ListResponse<AdminCommentItem>, number>;

const commentTargetOptions: { value: CommentTargetType | ""; label: string }[] = [
  { value: "", label: "全部评论" },
  { value: "post", label: "文章评论" },
  { value: "anime", label: "追番评论" },
];

export function CommentManager() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [targetType, setTargetType] = useState<CommentTargetType | "">("");
  // 分类进 queryKey：切换分类是另一份缓存，不会把两种评论的分页混在一起
  const commentListKey = [...commentQueryKey, targetType || "all"] as const;
  const query = useInfiniteQuery({
    queryKey: commentListKey,
    queryFn: ({ pageParam }) => adminApi.comments(pageParam, targetType || undefined),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const pagination = lastPage.pagination;
      return pagination && pagination.page * pagination.pageSize < pagination.total
        ? pagination.page + 1
        : undefined;
    },
  });
  // 乐观更新：点击瞬间在本地缓存中切换状态，请求失败自动回滚，避免「按了没反应、过一会突然刷新」的割裂感
  const mutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "visible" | "hidden" }) => adminApi.updateComment(id, status),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: commentListKey });
      const previous = queryClient.getQueryData<AdminCommentsData>(commentListKey);
      queryClient.setQueryData<AdminCommentsData>(commentListKey, (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.map((item) => (item.id === id ? { ...item, status } : item)),
              })),
            }
          : old,
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(commentListKey, context.previous);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "comments"] });
    },
  });
  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: string }) => adminApi.deleteComment(id),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: commentListKey });
      const previous = queryClient.getQueryData<AdminCommentsData>(commentListKey);
      queryClient.setQueryData<AdminCommentsData>(commentListKey, (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.filter((item) => item.id !== id),
                pagination: page.pagination
                  ? { ...page.pagination, total: Math.max(0, page.pagination.total - 1) }
                  : undefined,
              })),
            }
          : old,
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(commentListKey, context.previous);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "comments"] });
    },
  });
  const loadedCommentRows = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  // 番剧锐评的归属是番剧，文章评论的归属是文章，标签和标题都要分开取
  const commentTarget = (item: AdminCommentItem) =>
    item.targetType === "anime"
      ? { label: "评论番剧", title: item.animeTitle || item.targetSlug || "番剧未知" }
      : { label: "评论文章", title: item.postTitle || "文章未知" };
  const commentRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return loadedCommentRows.filter(
      (item) =>
        !term ||
        [item.username, item.postTitle, item.animeTitle, item.targetSlug, item.content]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(term),
    );
  }, [loadedCommentRows, search]);
  const totalCommentCount = query.data?.pages[0]?.pagination?.total ?? loadedCommentRows.length;
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!query.hasNextPage || query.isFetchingNextPage || query.isFetchNextPageError) return;
    if (search.trim()) {
      void query.fetchNextPage({ cancelRefetch: false });
      return;
    }

    const sentinel = loadMoreRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void query.fetchNextPage({ cancelRefetch: false });
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    search,
    query.fetchNextPage,
    query.hasNextPage,
    query.isFetchingNextPage,
    query.isFetchNextPageError,
  ]);
  const [expandedCommentId, setExpandedCommentId] = useState<string | null>(null);
  const expandedComment = commentRows.find((item) => item.id === expandedCommentId) ?? null;
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; seq: number; content: string } | null>(null);

  const commentsList =
    commentRows.length === 0 && !query.hasNextPage && !query.isFetchNextPageError ? null : (
      <div className="comment-table-responsive">
        <Paper className="comment-table-paper comment-list-paper" variant="outlined">
          <ul className="comment-card-list" role="list">
            {commentRows.map((item, index) => {
              const sequence = index + 1;
              const target = commentTarget(item);
              return (
                <li key={item.id}>
                  <article className="comment-card">
                    <header className="comment-card-header">
                      <div className="comment-card-author">
                        <span className="comment-card-avatar" aria-hidden="true">
                          {item.username?.trim().slice(0, 1) || "?"}
                        </span>
                        <div className="comment-card-author-copy">
                          <strong>{item.username || "匿名用户"}</strong>
                          {item.createdAt && (
                            <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString("zh-CN")}</time>
                          )}
                        </div>
                      </div>
                      <div className="comment-card-badges">
                        <span className="comment-card-index">#{sequence}</span>
                        <StatusChip status={item.status} />
                      </div>
                    </header>
                    <div className="comment-card-body">
                      <p className="comment-card-content">{item.content}</p>
                      {(item.content.length > 45 || item.content.includes("\n")) && (
                        <Button
                          className="comment-card-expand"
                          size="small"
                          variant="text"
                          aria-haspopup="dialog"
                          aria-label={`查看全文：${item.content.slice(0, 30)}`}
                          onClick={() => setExpandedCommentId(item.id)}
                        >
                          查看全文
                        </Button>
                      )}
                    </div>
                    <footer className="comment-card-footer">
                      <div className="comment-card-post">
                        <span>{target.label}</span>
                        <strong>{target.title}</strong>
                      </div>
                      <div className="comment-card-actions">
                        <Button
                          className="comment-card-toggle"
                          size="small"
                          variant="outlined"
                          startIcon={item.status === "visible" ? <VisibilityOffRounded /> : <VisibilityRounded />}
                          aria-label={`${item.status === "visible" ? "隐藏" : "恢复"}评论：${item.content.slice(0, 30)}`}
                          onClick={() =>
                            mutation.mutate({
                              id: item.id,
                              status: item.status === "visible" ? "hidden" : "visible",
                            })
                          }
                        >
                          {item.status === "visible" ? "隐藏" : "恢复"}
                        </Button>
                        <Button
                          className="comment-card-delete"
                          size="small"
                          variant="outlined"
                          color="error"
                          startIcon={<DeleteRounded />}
                          disabled={deleteMutation.isPending}
                          aria-label={`删除评论：${item.content.slice(0, 30)}`}
                          onClick={() =>
                            setConfirmDelete({
                              id: item.id,
                              seq: sequence,
                              content: item.content,
                            })
                          }
                        >
                          删除
                        </Button>
                      </div>
                    </footer>
                  </article>
                </li>
              );
            })}
          </ul>
        </Paper>
        <Box ref={loadMoreRef} className="comment-load-more" aria-live="polite">
          {query.isFetchingNextPage ? (
            <Typography component="span" role="status">正在加载更多评论…</Typography>
          ) : query.isFetchNextPageError ? (
            <Button size="small" variant="outlined" onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>
              加载失败，点击重试
            </Button>
          ) : query.hasNextPage ? (
            <Button size="small" variant="outlined" onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>
              加载更多评论
            </Button>
          ) : (
            <Typography component="span" color="text.secondary">已加载全部 {loadedCommentRows.length} 条评论</Typography>
          )}
        </Box>
      </div>
    );

  return (
    <Stack spacing={2}>
      <Paper className="admin-panel" variant="outlined" sx={{ gap: 2 }}>
        <header>
          <div>
            <Typography component="h2">评论管理</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
              搜索评论、调整显示状态，或删除不需要的评论。向下滚动可自动加载更多。
            </Typography>
          </div>
          <span className="status meta">
            当前结果 {commentRows.length} 条
            {loadedCommentRows.length < totalCommentCount && ` · 已加载 ${loadedCommentRows.length}/${totalCommentCount}`}
          </span>
        </header>
        <AdminToolbar
          search={search}
          onSearch={setSearch}
          onRefresh={() => void query.refetch()}
          extraActions={
            <FilterSelect
              value={targetType}
              onChange={(value) => {
                setTargetType(value);
                setExpandedCommentId(null);
              }}
              options={commentTargetOptions}
              label="评论分类"
            />
          }
        />
        {query.error && query.data && (
          <Box role="alert" sx={{ color: "error.main", fontSize: 13 }}>
            评论列表刷新失败，当前显示已加载的数据：{query.error instanceof Error ? query.error.message : "加载失败"}
          </Box>
        )}
        <StateBlock
          loading={query.isLoading}
          error={query.data ? undefined : query.error}
          empty={
            !query.isLoading &&
            !!query.data &&
            commentRows.length === 0 &&
            !query.hasNextPage &&
            !query.isFetchNextPageError
          }
        />
        {commentsList}
        <StateBlock error={mutation.error ?? deleteMutation.error} />
      </Paper>

      <Dialog
        open={expandedComment !== null}
        onClose={() => setExpandedCommentId(null)}
        aria-labelledby="comment-content-dialog-title"
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: { borderRadius: "18px", backgroundImage: "none" } }}
      >
        <DialogTitle
          id="comment-content-dialog-title"
          sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2, px: 3, pt: 2.5, pb: 1.5 }}
        >
          <Box>
            <Typography component="span" variant="h6" sx={{ fontWeight: 800 }}>评论全文</Typography>
            {expandedComment && (
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25 }}>
                {expandedComment.username ?? "匿名用户"} · {commentTarget(expandedComment).title}
              </Typography>
            )}
          </Box>
          <IconButton aria-label="关闭评论全文" onClick={() => setExpandedCommentId(null)} size="small">
            <CloseRounded />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ px: 3, py: 2.5, borderColor: "divider" }}>
          {expandedComment && (
            <DialogContentText sx={{ color: "text.primary", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {expandedComment.content}
            </DialogContentText>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setExpandedCommentId(null)}>关闭</Button>
        </DialogActions>
      </Dialog>

      {/* 删除确认弹窗 */}
      <Dialog
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        PaperProps={{ sx: { borderRadius: "18px", backgroundImage: "none" } }}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ fontWeight: 800, px: 3, pt: 2.5, pb: 1 }}>删除评论 #{confirmDelete?.seq}</DialogTitle>
        <DialogContent sx={{ px: 3 }}>
          <DialogContentText sx={{ fontSize: 13 }}>
            {confirmDelete && confirmDelete.content.length > 60 ? `${confirmDelete.content.slice(0, 60)}…` : confirmDelete?.content}
          </DialogContentText>
          <DialogContentText sx={{ fontSize: 13, mt: 1 }}>删除后无法恢复。</DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button
            variant="outlined"
            onClick={() => setConfirmDelete(null)}
            sx={{ fontWeight: 600, borderRadius: 2, px: 3, borderColor: "divider", color: "text.primary", "&:hover": { borderColor: "text.secondary" } }}
          >
            取消
          </Button>
          <Button
            variant="contained"
            color="error"
            disableElevation
            disabled={deleteMutation.isPending}
            onClick={() => {
              if (!confirmDelete) return;
              deleteMutation.mutate({ id: confirmDelete.id });
              setConfirmDelete(null);
            }}
            sx={{ borderRadius: 2, px: 3 }}
          >
            {deleteMutation.isPending ? "删除中…" : "删除"}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
export function UserManager() {
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();
  const [search, setSearch] = useState("");
  const [userOffset, setUserOffset] = useState(0);
  const query = useQuery({ queryKey: ["admin", "users"], queryFn: adminApi.users });
  const roleMutation = useMutation({ mutationFn: ({ id, role }: { id: string; role: "user" | "admin" }) => adminApi.updateUserRole(id, role), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["admin", "users"] }); } });
  const statusMutation = useMutation({ mutationFn: ({ id, status }: { id: string; status: "active" | "banned" }) => adminApi.updateUserStatus(id, status), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["admin", "users"] }); } });
  const items = (query.data?.items ?? []).filter((item) => !search.trim() || [item.username, item.email, item.role, item.status].filter(Boolean).join(" ").toLowerCase().includes(search.toLowerCase()));
  const userTableRef = useRef<HTMLDivElement>(null);
  const userPagerRef = useRef<HTMLDivElement>(null);
  const userPageSize = useTablePageSize(userTableRef, items.length, userPagerRef);
  const userPageCount = Math.max(1, Math.ceil(items.length / userPageSize));
  const userPageOffset = Math.min(Math.floor(userOffset / userPageSize), userPageCount - 1) * userPageSize;
  const userPageItems = useMemo(
    () => items.slice(userPageOffset, userPageOffset + userPageSize),
    [items, userPageOffset, userPageSize],
  );
  const ownerId = query.data?.ownerId ?? null;
  const isSiteOwner = !!currentUser && currentUser.id === ownerId;

  // 角色按钮：仅站长可提权/降级，且站长自身不可变更（防止管理员互相提权套娃）
  const canToggleRole = (item: AdminUser) => isSiteOwner && !item.isOwner;
  // 封禁按钮：不能封禁自己或站长；封禁其他管理员仅站长可操作
  const canToggleStatus = (item: AdminUser) => {
    if (currentUser?.id === item.id) return false;
    if (item.isOwner) return false;
    if (item.role === "admin" && !isSiteOwner) return false;
    return true;
  };

  return (
    <Stack spacing={3}>
      <Box>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 1.5 }}>
          <Typography sx={{ fontWeight: 800 }}>用户</Typography>
        </Stack>
        <AdminToolbar
          search={search}
          onSearch={(value) => {
            setSearch(value);
            setUserOffset(0);
          }}
          onRefresh={() => void query.refetch()}
        />
        <StateBlock loading={query.isLoading} error={query.error} empty={!query.isLoading && items.length === 0} />
      {items.length > 0 && (
        <Paper ref={userTableRef} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow><TableCell>用户</TableCell><TableCell>角色</TableCell><TableCell>状态</TableCell><TableCell align="right">操作</TableCell></TableRow>
            </TableHead>
            <TableBody>
              {userPageItems.map((item) => (
                <TableRow key={item.id} hover>
                  <TableCell>
                    <Typography sx={{ fontWeight: 800 }}>{item.username}</Typography>
                    <Typography variant="caption" color="text.secondary">{item.email || "无邮箱"}</Typography>
                  </TableCell>
                  <TableCell>
                    {item.isOwner ? (
                      <span className="status role cat-insult">站长</span>
                    ) : item.role === "admin" ? (
                      <span className="status role">管理员</span>
                    ) : (
                      <span className="status role draft">用户</span>
                    )}
                  </TableCell>
                  <TableCell><StatusChip status={item.status} /></TableCell>
                  <TableCell align="right">
                    <Stack direction="row" spacing={1} justifyContent="flex-end">
                      {canToggleRole(item) && (
                        <Button size="small" className="role-toggle-btn" startIcon={<ShieldRounded />} onClick={() => roleMutation.mutate({ id: item.id, role: item.role === "admin" ? "user" : "admin" })}>{item.role === "admin" ? "设为用户" : "设为管理员"}</Button>
                      )}
                      {canToggleStatus(item) && (
                        <Button size="small" color={item.status === "active" ? "error" : "success"} startIcon={<BlockRounded />} onClick={() => statusMutation.mutate({ id: item.id, status: item.status === "active" ? "banned" : "active" })}>{item.status === "active" ? "封禁" : "解禁"}</Button>
                      )}
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>
      )}
      {items.length > userPageSize && (
        <Box ref={userPagerRef} sx={{ display: "flow-root" }}>
          <Pagination
            pageSize={userPageSize}
            total={items.length}
            offset={userPageOffset}
            onOffsetChange={setUserOffset}
            prefixLabel="用户"
          />
        </Box>
      )}
      </Box>
    </Stack>
  );
}
