import { Box, Button, Checkbox, Collapse, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Divider, IconButton, ListItemText, ListSubheader, MenuItem, MenuList, Paper, Popover, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { BlockRounded, CloseRounded, DeleteRounded, ExpandMoreRounded, ReportProblemRounded, ShieldRounded, VisibilityOffRounded, VisibilityRounded } from "@mui/icons-material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi } from "./adminApi";
import type { AdminAuditLog, AdminCommentItem, AdminUser, AuditAction, AuditModule, ListResponse } from "./adminApi";
import { AdminToolbar, FilterSelect, StateBlock, StatusChip } from "./AdminPrimitives";
import { useAuth } from "../hooks/useAuth";
import { useSiteConfig } from "../context/SiteConfigProvider";
import { useMemo, useRef, useState } from "react";
import { AUDIT_ACTIONS, AUDIT_ACTION_LABELS, AUDIT_ACTION_TONES, AUDIT_MODULES, AUDIT_MODULE_LABELS } from "../../../common/validators/admin.schema";
import { LogConsole } from "./LogConsole";
import type { LogConsoleLine } from "./LogConsole";
import { groupCommentReports, mergeCommentReportsIntoComments } from "./commentReview";
import { Pagination, useTablePageSize } from "./TablePagination";

// AI 危险分：与 .status 状态徽章同款尺寸与主题配色（>=70 红，40-69 琥珀，<40 绿）
function scoreChip(score: number | null) {
  if (score == null) return <span className="status hidden">未评分</span>;
  const cls = score >= 70 ? "cat-insult" : score >= 40 ? "cat-ad" : "cat-normal";
  return <span className={`status ${cls}`}>{`危险分 ${score}`}</span>;
}

// AI 内容分类标签：与 .status 状态徽章同款主题变量配色（骂人=红，广告=琥珀，正常=绿）；未分类不显示
function categoryChip(category: "insult" | "ad" | "normal" | null) {
  if (!category) return null;
  const cls = category === "insult" ? "cat-insult" : category === "ad" ? "cat-ad" : "cat-normal";
  const label = category === "insult" ? "骂人" : category === "ad" ? "广告" : "正常";
  return <span className={`status ${cls}`}>{label}</span>;
}

// 审核来源：AI 自动审核 / 管理员手动操作（附具体管理员名）/ 未审核
function moderatorText(modSource: "ai" | "admin" | null, moderatorName: string | null) {
  if (modSource === "ai") return "AI 审核";
  if (modSource === "admin") return moderatorName ?? "未知";
  return "未审核";
}

// 审核来源标签：AI 审核 / 未审核 保持固定文案；人工审核时只显示「角色徽章」，
// 文字跟随站点配置的 badgeConfig（站长=owner，其他管理员=admin），与前台评论区一致。
function moderatorTag(
  modSource: "ai" | "admin" | null,
  moderatorName: string | null,
  moderatorIsOwner: boolean | undefined,
  badge: { owner: string; admin: string },
) {
  if (modSource === "admin") {
    return <span className={`status ${moderatorIsOwner ? "cat-insult" : ""}`}>{moderatorIsOwner ? badge.owner : badge.admin}</span>;
  }
  return <span className="status meta">{moderatorText(modSource, moderatorName)}</span>;
}

// 操作记录的动作标签：所有后端写操作的统一字典（create=绿，delete/ban=红，其余=灰）
function auditActionLabel(action: AdminAuditLog["action"]) {
  return <span className={`status ${AUDIT_ACTION_TONES[action]}`}>{AUDIT_ACTION_LABELS[action]}</span>;
}

// AI 调用记录：ai.ts 把「功能 / 模型 / 耗时 / 请求 / 返回 / 错误」序列化进 detail，
// 这里解析出来拆成控制台里的多行正文，与普通操作的 detail 纯文本共存
type AiAuditDetail = {
  feature?: string;
  model?: string;
  durationMs?: number;
  ok?: boolean;
  requestText?: string | null;
  responseText?: string | null;
  error?: string | null;
};
const AI_FEATURE_LABELS: Record<string, string> = {
  chat: "编辑器问答",
  "complete-post": "文章补全",
  "polish-moment": "润色瞬间",
  "complete-project": "项目信息补全",
  "polish-page": "润色页面",
  "generate-page": "生成页面",
  "fill-friend-link": "整理友链",
  "comment-moderate": "评论审核",
  "report-review": "举报审核",
};
const aiFeatureLabel = (feature: string) => AI_FEATURE_LABELS[feature] ?? feature;

function parseAiDetail(detail: string): AiAuditDetail | null {
  if (!detail.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(detail) as AiAuditDetail;
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

// 一条记录在控制台里的正文：AI 调用拆出「请求 / 返回 / 错误」，其他记录直接铺开 detail 全文
function auditBody(log: AdminAuditLog) {
  if (log.module === "ai" && log.action === "ai") {
    const parsed = parseAiDetail(log.detail ?? "");
    if (parsed) {
      return [
        parsed.requestText ? { label: "请求", text: parsed.requestText } : null,
        parsed.responseText ? { label: "返回", text: parsed.responseText } : null,
        parsed.error ? { label: "错误", text: parsed.error } : null,
      ].filter((entry): entry is { label: string; text: string } => entry !== null);
    }
  }
  return log.detail ? [{ text: log.detail }] : undefined;
}

export function CommentManager() {
  const queryClient = useQueryClient();
  const siteConfig = useSiteConfig();
  const badge = siteConfig.badgeConfig;
  const [search, setSearch] = useState("");
  const query = useQuery({ queryKey: ["admin", "comments"], queryFn: adminApi.comments });
  // 乐观更新：点击瞬间在本地缓存中切换状态，请求失败自动回滚，避免「按了没反应、过一会突然刷新」的割裂感
  const mutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "visible" | "hidden" }) => adminApi.updateComment(id, status),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ["admin", "comments"] });
      const previous = queryClient.getQueryData<ListResponse<AdminCommentItem>>(["admin", "comments"]);
      queryClient.setQueryData<ListResponse<AdminCommentItem>>(["admin", "comments"], (old) =>
        old ? { ...old, items: old.items.map((item) => (item.id === id ? { ...item, status } : item)) } : old,
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(["admin", "comments"], context.previous);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "comments"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "comment-reports"] });
    },
  });
  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: string }) => adminApi.deleteComment(id),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: ["admin", "comments"] });
      const previous = queryClient.getQueryData<ListResponse<AdminCommentItem>>(["admin", "comments"]);
      queryClient.setQueryData<ListResponse<AdminCommentItem>>(["admin", "comments"], (old) =>
        old
          ? {
              ...old,
              items: old.items.filter((item) => item.id !== id),
              pagination: old.pagination ? { ...old.pagination, total: old.pagination.total - 1 } : undefined,
            }
          : old,
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(["admin", "comments"], context.previous);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "comments"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "comment-reports"] });
    },
  });
  const reportsQuery = useQuery({ queryKey: ["admin", "comment-reports"], queryFn: () => adminApi.commentReports("all") });
  const reportGroups = useMemo(() => groupCommentReports(reportsQuery.data?.items ?? []), [reportsQuery.data]);
  const commentRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return mergeCommentReportsIntoComments(query.data?.items ?? [], reportGroups).filter(
      (item) =>
        !term ||
        [
          item.username,
          item.postTitle,
          item.content,
          ...item.reports.flatMap((report) => [report.reporterName, report.aiReason]),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(term),
    );
  }, [query.data, reportGroups, search]);
  const reportedCommentCount = commentRows.filter((item) => item.reports.length > 0).length;
  const pendingReportCount = commentRows.reduce(
    (count, item) => count + item.reports.filter((report) => report.status === "pending").length,
    0,
  );
  const commentTableRef = useRef<HTMLDivElement>(null);
  const commentPagerRef = useRef<HTMLDivElement>(null);
  const [commentOffset, setCommentOffset] = useState(0);
  const commentPageSize = useTablePageSize(commentTableRef, commentRows.length, commentPagerRef);
  const commentPageCount = Math.max(1, Math.ceil(commentRows.length / commentPageSize));
  const pageOffset = Math.min(Math.floor(commentOffset / commentPageSize), commentPageCount - 1) * commentPageSize;
  const commentPageRows = useMemo(
    () => commentRows.slice(pageOffset, pageOffset + commentPageSize),
    [commentRows, pageOffset, commentPageSize],
  );
  const [commentsOpen, setCommentsOpen] = useState(true);
  const [reviewingCommentId, setReviewingCommentId] = useState<string | null>(null);
  const reviewingComment = commentRows.find((item) => item.id === reviewingCommentId) ?? null;
  const [expandedCommentId, setExpandedCommentId] = useState<string | null>(null);
  const expandedComment = commentRows.find((item) => item.id === expandedCommentId) ?? null;
  const resolveMutation = useMutation({
    mutationFn: async ({ ids, resolution }: { ids: string[]; resolution: "confirmed" | "dismissed" }) =>
      Promise.all(ids.map((id) => adminApi.resolveCommentReport(id, resolution))),
    onSuccess: () => setReviewingCommentId(null),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "comment-reports"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "comments"] });
    },
  });
  // 删除确认弹窗（替代浏览器原生 confirm）
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; seq: number; content: string } | null>(null);

  // Keep the integrated list stable while its collapse is animating.
  const commentsTable = useMemo(
    () =>
      commentRows.length === 0 ? null : (
        <>
          <div className="comment-table-responsive">
            <Paper ref={commentTableRef} className="comment-table-paper" variant="outlined">
              <Table className="admin-comment-table" aria-label="全部评论列表" size="small" sx={{ tableLayout: "fixed" }}>
                <TableHead>
                  <TableRow>
                    <TableCell className="comment-col-index">#</TableCell>
                    <TableCell className="comment-col-content">评论</TableCell>
                    <TableCell className="comment-col-post">文章</TableCell>
                    <TableCell className="comment-col-user">用户</TableCell>
                    <TableCell className="comment-col-status">状态</TableCell>
                    <TableCell className="comment-col-actions" align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {commentPageRows.map((item, index) => {
                    const pendingReports = item.reports.filter((report) => report.status === "pending");

                    return (
                      <TableRow key={item.id} className="comment-table-row" hover>
                        <TableCell className="comment-col-index">
                          <span className="comment-card-label">序号</span>
                          <Typography variant="caption" sx={{ fontFamily: "monospace", color: "text.secondary" }}>
                            {pageOffset + index + 1}
                          </Typography>
                        </TableCell>
                        <TableCell className="comment-col-content">
                          <span className="comment-card-label">评论 #{pageOffset + index + 1}</span>
                          <div className="comment-preview-row">
                            <Typography className="comment-preview">{item.content}</Typography>
                            {(item.content.length > 45 || item.content.includes("\n")) && (
                              <Button
                                className="comment-expand-button"
                                size="small"
                                variant="text"
                                aria-haspopup="dialog"
                                aria-label={`展开评论全文：${item.content.slice(0, 30)}`}
                                onClick={() => setExpandedCommentId(item.id)}
                              >
                                展开
                              </Button>
                            )}
                          </div>
                          <Typography className="comment-created-at" variant="caption" color="text.secondary">
                            {item.createdAt
                              ? new Date(item.createdAt).toLocaleString("zh-CN")
                              : item.reports[0]
                                ? `举报时间：${new Date(item.reports[0].createdAt).toLocaleString("zh-CN")}`
                                : ""}
                          </Typography>
                        </TableCell>
                        <TableCell className="comment-col-post">
                          <span className="comment-card-label">文章</span>
                          <Typography className="comment-cell-ellipsis" title={item.postTitle ?? "—"} noWrap>
                            {item.postTitle ?? "—"}
                          </Typography>
                        </TableCell>
                        <TableCell className="comment-col-user">
                          <span className="comment-card-label">用户</span>
                          <Typography className="comment-cell-ellipsis" title={item.username ?? "—"} noWrap>
                            {item.username ?? "—"}
                          </Typography>
                        </TableCell>
                        <TableCell className="comment-col-status">
                          <span className="comment-card-label">状态</span>
                          <div className="comment-status-list">
                            <StatusChip status={item.status} />
                            {item.aiScore != null && scoreChip(item.aiScore)}
                            {categoryChip(item.aiCategory)}
                            {item.reportOnly && <span className="status meta">较早评论</span>}
                            {moderatorTag(item.modSource, item.moderatorName, item.moderatorIsOwner, badge)}
                          </div>
                        </TableCell>
                        <TableCell className="comment-col-actions" align="right">
                          <span className="comment-card-label">操作</span>
                          <div className="comment-row-actions">
                            {item.reports.length > 0 && (
                              <Button
                                size="small"
                                variant={pendingReports.length > 0 ? "outlined" : "text"}
                                color={pendingReports.length > 0 ? "warning" : "inherit"}
                                startIcon={<ReportProblemRounded />}
                                aria-haspopup="dialog"
                                aria-label={
                                  pendingReports.length > 0
                                    ? `审核这条评论的 ${pendingReports.length} 条待处理举报`
                                    : `查看这条评论的 ${item.reports.length} 条举报记录`
                                }
                                title={
                                  pendingReports.length > 0
                                    ? `审核 ${pendingReports.length} 条待处理举报`
                                    : `查看 ${item.reports.length} 条举报记录`
                                }
                                onClick={() => {
                                  resolveMutation.reset();
                                  setReviewingCommentId(item.id);
                                }}
                                sx={{ whiteSpace: "nowrap" }}
                              >
                                {pendingReports.length > 0 ? `待审 ${pendingReports.length}` : `举报 ${item.reports.length}`}
                              </Button>
                            )}
                            <Button
                              size="small"
                              startIcon={item.status === "visible" ? <VisibilityOffRounded /> : <VisibilityRounded />}
                              onClick={() =>
                                mutation.mutate({
                                  id: item.id,
                                  status: item.status === "visible" ? "hidden" : "visible",
                                })
                              }
                            >
                              {item.status === "pending" ? "通过" : item.status === "visible" ? "隐藏" : "恢复"}
                            </Button>
                            <Button
                              size="small"
                              color="error"
                              startIcon={<DeleteRounded />}
                              disabled={deleteMutation.isPending}
                              onClick={() =>
                                setConfirmDelete({
                                  id: item.id,
                                  seq: pageOffset + index + 1,
                                  content: item.content,
                                })
                              }
                            >
                              删除
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Paper>
            {commentRows.length > commentPageSize && (
              <Box ref={commentPagerRef} sx={{ display: "flow-root" }}>
                <Pagination
                  pageSize={commentPageSize}
                  total={commentRows.length}
                  offset={pageOffset}
                  onOffsetChange={setCommentOffset}
                  prefixLabel="评论"
                />
              </Box>
            )}
          </div>
        </>
      ),
    [
      commentRows,
      commentPageRows,
      commentPageSize,
      pageOffset,
      badge,
      resolveMutation.reset,
      mutation.mutate,
      deleteMutation.isPending,
    ],
  );

  return (
    <Stack spacing={3}>
      <Box>
        <Box
          component="button"
          type="button"
          aria-expanded={commentsOpen}
          aria-controls="admin-comments-panel"
          onClick={() => setCommentsOpen((v) => !v)}
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            mb: commentsOpen ? 1.5 : 0,
            p: 0,
            border: 0,
            background: "transparent",
            color: "text.primary",
            font: "inherit",
            textAlign: "left",
            cursor: "pointer",
            userSelect: "none",
            width: "fit-content",
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 3, borderRadius: 1 },
          }}
        >
          <ExpandMoreRounded sx={{ fontSize: 20, color: "text.secondary", transform: commentsOpen ? "none" : "rotate(-90deg)", transition: "transform 150ms" }} />
          <Typography component="span" sx={{ fontWeight: 800 }}>全部评论</Typography>
          <Typography component="span" variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
            共 {commentRows.length} 条
            {reportedCommentCount > 0 ? ` · ${reportedCommentCount} 条有举报` : ""}
            {pendingReportCount > 0 ? ` · ${pendingReportCount} 条待处理` : ""}
          </Typography>
        </Box>
        <Collapse id="admin-comments-panel" in={commentsOpen}>
          <AdminToolbar
            search={search}
            onSearch={(value) => {
              setSearch(value);
              setCommentOffset(0);
            }}
          />
          <StateBlock
            loading={query.isLoading}
            error={query.error}
            empty={!query.isLoading && !reportsQuery.isLoading && commentRows.length === 0}
          />
          {reportsQuery.isLoading && (
            <Typography variant="caption" color="text.secondary" role="status">
              举报记录加载中…
            </Typography>
          )}
          {reportsQuery.isError && <StateBlock error={reportsQuery.error} />}
          {commentsTable}
        </Collapse>
      </Box>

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
                {expandedComment.username ?? "匿名用户"} · {expandedComment.postTitle ?? "文章未知"}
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

      <Dialog
        open={reviewingComment !== null}
        onClose={() => {
          if (!resolveMutation.isPending) setReviewingCommentId(null);
        }}
        aria-labelledby="comment-report-dialog-title"
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: { borderRadius: "18px", backgroundImage: "none" } }}
      >
        <DialogTitle
          id="comment-report-dialog-title"
          sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2, px: 3, pt: 2.5, pb: 1.5 }}
        >
          <Box>
            <Typography component="span" variant="h6" sx={{ fontWeight: 800 }}>举报审核</Typography>
            {reviewingComment && (
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25 }}>
                {reviewingComment.reports.filter((report) => report.status === "pending").length > 0
                  ? `${reviewingComment.reports.filter((report) => report.status === "pending").length} 条待处理`
                  : `${reviewingComment.reports.length} 条举报记录已处理`}
              </Typography>
            )}
          </Box>
          <IconButton
            aria-label="关闭举报审核"
            disabled={resolveMutation.isPending}
            onClick={() => setReviewingCommentId(null)}
            size="small"
          >
            <CloseRounded />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ px: 3, py: 2.5, borderColor: "divider" }}>
          {reviewingComment && (
            <Stack spacing={2}>
              <Paper className="comment-report-target" variant="outlined" sx={{ p: 2 }}>
                <Box className="comment-report-target-header">
                  <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 800 }}>被举报评论</Typography>
                  <StatusChip status={reviewingComment.status} />
                </Box>
                <Box component="dl" className="comment-report-fields">
                  <Box component="div" className="comment-report-field">
                    <Typography component="dt" variant="caption" color="text.secondary" className="comment-report-field-label">
                      评论作者
                    </Typography>
                    <Typography component="dd" variant="body2" className="comment-report-field-value">
                      {reviewingComment.username || "用户信息不可用"}
                    </Typography>
                  </Box>
                  <Box component="div" className="comment-report-field comment-report-field-content">
                    <Typography component="dt" variant="caption" color="text.secondary" className="comment-report-field-label">
                      评论内容
                    </Typography>
                    <DialogContentText
                      component="dd"
                      variant="body2"
                      className="comment-report-field-value"
                      sx={{ color: "text.primary" }}
                    >
                      {reviewingComment.content}
                    </DialogContentText>
                  </Box>
                  <Box component="div" className="comment-report-field">
                    <Typography component="dt" variant="caption" color="text.secondary" className="comment-report-field-label">
                      所属文章
                    </Typography>
                    <Typography component="dd" variant="body2" className="comment-report-field-value">
                      {reviewingComment.postTitle ?? "文章未知"}
                    </Typography>
                  </Box>
                </Box>
                {reviewingComment.reportOnly && <span className="status meta">较早评论</span>}
              </Paper>

              <Stack spacing={1}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 800 }}>
                  举报记录（{reviewingComment.reports.length}）
                </Typography>
                {reviewingComment.reports.map((report) => (
                  <Paper key={report.id} className="comment-report-record" variant="outlined" sx={{ p: 1.75 }}>
                    <Stack spacing={1}>
                      <Box className="comment-report-record-header">
                        <Box className="comment-report-reporter">
                          <Typography variant="caption" color="text.secondary">举报人</Typography>
                          <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                            {report.reporterName || "未知用户"}
                          </Typography>
                        </Box>
                        <span
                          className={`status ${
                            report.status === "pending"
                              ? "warn"
                              : report.resolution === "confirmed"
                                ? "res-confirmed"
                                : report.resolution === "dismissed"
                                  ? "res-dismissed"
                                  : "meta"
                          }`}
                        >
                          {report.status === "pending"
                            ? "待处理"
                            : report.resolution === "confirmed"
                              ? "已屏蔽"
                              : report.resolution === "dismissed"
                                ? "已驳回"
                                : "已处理"}
                        </span>
                      </Box>
                      <Box className="comment-report-record-time">
                        <Typography variant="caption" color="text.secondary">举报时间</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {new Date(report.createdAt).toLocaleString("zh-CN")}
                        </Typography>
                      </Box>
                      <div className="status-grid">
                        {scoreChip(report.aiScore)}
                        {categoryChip(report.commentAiCategory)}
                      </div>
                      <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {report.aiReason ? `AI 意见：${report.aiReason}` : "未生成审查意见"}
                      </Typography>
                    </Stack>
                  </Paper>
                ))}
              </Stack>
            </Stack>
          )}
          <StateBlock error={resolveMutation.error} />
        </DialogContent>
        <DialogActions className="comment-report-dialog-actions" sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setReviewingCommentId(null)} disabled={resolveMutation.isPending}>
            关闭
          </Button>
          {reviewingComment && reviewingComment.reports.some((report) => report.status === "pending") && (
            <>
              <Button
                color="error"
                variant="outlined"
                disabled={resolveMutation.isPending}
                onClick={() => {
                  const ids = reviewingComment.reports.filter((report) => report.status === "pending").map((report) => report.id);
                  resolveMutation.mutate({ ids, resolution: "confirmed" });
                }}
              >
                {resolveMutation.isPending ? "处理中…" : "属实并屏蔽评论"}
              </Button>
              <Button
                variant="contained"
                disabled={resolveMutation.isPending}
                onClick={() => {
                  const ids = reviewingComment.reports.filter((report) => report.status === "pending").map((report) => report.id);
                  resolveMutation.mutate({ ids, resolution: "dismissed" });
                }}
              >
                {resolveMutation.isPending ? "处理中…" : "驳回并恢复评论"}
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>

      {/* 同时刷新评论与举报信息 */}
      <div className="config-save-row sticky">
        <button
          className="button ghost"
          type="button"
          disabled={reportsQuery.isFetching || query.isFetching}
          onClick={() => {
            void reportsQuery.refetch();
            void query.refetch();
          }}
        >
          ↻ 刷新
        </button>
      </div>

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
          <DialogContentText sx={{ fontSize: 13, mt: 1 }}>其所有回复与关联举报记录会一并删除，不可恢复。</DialogContentText>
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
  const siteConfig = useSiteConfig();
  const badge = siteConfig.badgeConfig;
  const [search, setSearch] = useState("");
  const [userOffset, setUserOffset] = useState(0);
  const query = useQuery({ queryKey: ["admin", "users"], queryFn: adminApi.users });
  const roleMutation = useMutation({ mutationFn: ({ id, role }: { id: string; role: "user" | "admin" }) => adminApi.updateUserRole(id, role), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["admin", "users"] }); await queryClient.invalidateQueries({ queryKey: ["admin", "audit-logs"] }); } });
  const statusMutation = useMutation({ mutationFn: ({ id, status }: { id: string; status: "active" | "banned" }) => adminApi.updateUserStatus(id, status), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["admin", "users"] }); await queryClient.invalidateQueries({ queryKey: ["admin", "audit-logs"] }); } });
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
                      <span className="status role cat-insult">{badge.owner}</span>
                    ) : item.role === "admin" ? (
                      <span className="status role">{badge.admin}</span>
                    ) : (
                      <span className="status role draft">{badge.user}</span>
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

function AuditFilters({
  modules,
  actions,
  onModulesChange,
  onActionsChange,
}: {
  modules: AuditModule[];
  actions: AuditAction[];
  onModulesChange: (selected: AuditModule[]) => void;
  onActionsChange: (selected: AuditAction[]) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = Boolean(anchor);
  const selectedCount = modules.length + actions.length;
  const toggle = <T extends string>(selected: T[], onChange: (next: T[]) => void, value: T) => {
    onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  };

  return (
    <>
      <button
        className={`button ghost audit-filter-trigger${selectedCount ? " active" : ""}`}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        筛选{selectedCount > 0 ? ` · ${selectedCount}` : ""}
        <span aria-hidden="true">{open ? "▲" : "▼"}</span>
      </button>
      <Popover
        open={open}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        slotProps={{
          paper: {
            className: "audit-filter-paper",
            sx: (theme) => ({
              mt: 0.5,
              minWidth: Math.max(anchor?.offsetWidth ?? 0, 240),
              maxHeight: "min(70vh, 560px)",
              overflowY: "auto",
              backgroundColor: theme.palette.mode === "dark" ? "#0b1326" : "#fff",
              backgroundImage: "none",
              color: theme.palette.text.primary,
              backdropFilter: "none",
            }),
          },
        }}
      >
        <MenuList dense aria-label="后台日志筛选">
          <ListSubheader disableSticky component="li" sx={{ lineHeight: "36px", bgcolor: "transparent", fontWeight: 800 }}>
            区域
          </ListSubheader>
          {AUDIT_MODULES.map((value) => {
            const checked = modules.includes(value);
            return (
              <MenuItem key={value} role="menuitemcheckbox" aria-checked={checked} onClick={() => toggle(modules, onModulesChange, value)}>
                <Checkbox checked={checked} size="small" tabIndex={-1} disableRipple />
                <ListItemText primary={AUDIT_MODULE_LABELS[value]} />
              </MenuItem>
            );
          })}
          <Divider component="li" sx={{ my: 0.5 }} />
          <ListSubheader disableSticky component="li" sx={{ lineHeight: "36px", bgcolor: "transparent", fontWeight: 800 }}>
            动作
          </ListSubheader>
          {AUDIT_ACTIONS.map((value) => {
            const checked = actions.includes(value);
            return (
              <MenuItem key={value} role="menuitemcheckbox" aria-checked={checked} onClick={() => toggle(actions, onActionsChange, value)}>
                <Checkbox checked={checked} size="small" tabIndex={-1} disableRipple />
                <ListItemText primary={AUDIT_ACTION_LABELS[value]} />
              </MenuItem>
            );
          })}
          {selectedCount > 0 && (
            <>
              <Divider component="li" sx={{ my: 0.5 }} />
              <MenuItem
                onClick={() => {
                  onModulesChange([]);
                  onActionsChange([]);
                }}
                sx={{ justifyContent: "center", color: "text.secondary" }}
              >
                清除全部筛选
              </MenuItem>
            </>
          )}
        </MenuList>
      </Popover>
    </>
  );
}

// 后台日志：登录、评论、举报、AI 调用与所有后台写操作的统一流水，可按区域和动作多选筛选。
// 与 AI 后台共用同一个日志控制台（LogConsole）：长文本按真实换行整段铺开，不省略、不折叠，
// 最新一条贴在底部并自动跟随滚动 —— 表格式的「单行省略 + 悬浮窗展开」在这里全部去掉。
// 按用户设定的间隔自动刷新（近似实时）：控制台内部只在用户停在底部时才自动跟到底，
// 正在回看旧日志时不会被新数据拽走。
export function AuditLogManager() {
  const [live, setLive] = useState(true);
  const [modules, setModules] = useState<AuditModule[]>([]);
  const [actions, setActions] = useState<AuditAction[]>([]);
  const [refreshSeconds, setRefreshSeconds] = useState(15);
  const [refreshSecondsDraft, setRefreshSecondsDraft] = useState("15");
  const [refreshSecondsError, setRefreshSecondsError] = useState("");

  // 控制台一次只取最近 200 条：长文本整段铺开后单屏放不下全部历史，
  // 但后台操作频率低，200 条足够覆盖近几天的写操作，且请求体小、翻页也快
  const limit = 200;
  const logsQuery = useQuery({
    queryKey: ["admin", "audit-logs", { limit, offset: 0, modules, actions }],
    queryFn: () => adminApi.auditLogs({ limit, offset: 0, module: modules, action: actions }),
    placeholderData: (previousData) => previousData,
    refetchInterval: live ? refreshSeconds * 1000 : false,
  });
  const data = logsQuery.data;
  const items = data?.items ?? [];
  const total = data?.pagination.total ?? 0;

  // 倒序（新→旧）渲染：控制台把最新一条贴在底部，与真实终端一致
  const lines = useMemo<LogConsoleLine[]>(
    () =>
      items.map((log) => ({
        id: log.id,
        at: log.createdAt,
        danger: log.action === "delete" || log.action === "ban" || log.action === "report",
        head: (
          <>
            <span style={{ fontWeight: 800 }}>{log.actorName}</span>
            <span style={{ margin: "0 6px", color: "#6e7a99" }}>›</span>
            {AUDIT_MODULE_LABELS[log.module] ?? log.module}
            <span style={{ margin: "0 6px", color: "#6e7a99" }}>›</span>
            {auditActionLabel(log.action)}
          </>
        ),
        tail: log.targetName ? `${log.targetName}${log.targetType ? ` (${log.targetType})` : ""}` : undefined,
        body: auditBody(log),
      })),
    [items],
  );

  const applyRefreshSeconds = () => {
    const seconds = Number(refreshSecondsDraft);
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) {
      setRefreshSecondsError("请输入 5–300 之间的整数");
      setRefreshSecondsDraft(String(refreshSeconds));
      return;
    }
    setRefreshSeconds(seconds);
    setRefreshSecondsDraft(String(seconds));
    setRefreshSecondsError("");
  };

  return (
    <Stack spacing={3}>
      <Box>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 1.5, flexWrap: "wrap", gap: 1.5 }}>
          <Typography sx={{ fontWeight: 800 }}>后台日志</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
            共 {total} 条记录 · 登录 / 评论 / 举报 / AI 调用 / 后台操作{total > items.length ? ` · 显示最近 ${items.length} 条` : ""}
          </Typography>
          <Box sx={{ flex: 1, display: { xs: "none", sm: "block" } }} />
          <Box
            className="audit-log-toolbar-actions"
            sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, justifyContent: { xs: "center", sm: "flex-start" } }}
          >
            <button className="button ghost" type="button" onClick={() => void logsQuery.refetch()}>↻ 刷新</button>
            <label className="log-refresh-interval">
              <input
                type="number"
                min={5}
                max={300}
                step={1}
                inputMode="numeric"
                aria-label="自动刷新间隔（秒）"
                aria-invalid={!!refreshSecondsError}
                aria-describedby={refreshSecondsError ? "log-refresh-interval-error" : undefined}
                value={refreshSecondsDraft}
                onChange={(event) => {
                  setRefreshSecondsDraft(event.target.value);
                  if (refreshSecondsError) setRefreshSecondsError("");
                }}
                onBlur={applyRefreshSeconds}
                title="输入 5–300 秒，离开输入框后应用"
              />
              <span>秒</span>
            </label>
            <button
              className={`button audit-refresh-toggle ${live ? "is-running" : "is-paused"}`}
              type="button"
              onClick={() => setLive((v) => !v)}
              aria-label={live ? "暂停自动刷新" : "启动自动刷新"}
              title={live ? `每 ${refreshSeconds} 秒自动刷新，点击暂停` : "自动刷新已暂停，点击启动"}
            >
              {live ? "Ⅱ 暂停" : "▶ 启动"}
            </button>
            <AuditFilters
              modules={modules}
              actions={actions}
              onModulesChange={setModules}
              onActionsChange={setActions}
            />
          </Box>
          {refreshSecondsError && (
            <span id="log-refresh-interval-error" className="log-refresh-interval-error" role="alert">
              {refreshSecondsError}
            </span>
          )}
        </Stack>
        <StateBlock loading={logsQuery.isLoading} error={logsQuery.error} />
        <LogConsole
          lines={lines}
          countLabel={`最近 ${items.length} 条`}
          emptyMessage={modules.length || actions.length ? "当前筛选条件下没有日志，试试调整或清除筛选。" : "暂无后台日志记录"}
        />
      </Box>
    </Stack>
  );
}
