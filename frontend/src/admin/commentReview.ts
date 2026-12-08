import type { AdminCommentItem, AdminCommentReport } from "./adminApi";

export type CommentReviewRow = Omit<AdminCommentItem, "username" | "postTitle" | "createdAt"> & {
  username: string | null;
  postTitle: string | null;
  createdAt: string | null;
  reports: AdminCommentReport[];
  reportOnly: boolean;
};

export function groupCommentReports(reports: AdminCommentReport[]) {
  const sorted = [...reports].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const byComment = new Map<string, AdminCommentReport[]>();

  for (const report of sorted) {
    const group = byComment.get(report.commentId);
    if (group) group.push(report);
    else byComment.set(report.commentId, [report]);
  }

  return [...byComment.values()].sort((a, b) => {
    const aPending = a.some((report) => report.status === "pending");
    const bPending = b.some((report) => report.status === "pending");
    if (aPending !== bPending) return aPending ? -1 : 1;
    return new Date(b[0].createdAt).getTime() - new Date(a[0].createdAt).getTime();
  });
}

export function mergeCommentReportsIntoComments(
  comments: AdminCommentItem[],
  reportGroups: AdminCommentReport[][],
): CommentReviewRow[] {
  const reportsByComment = new Map<string, AdminCommentReport[]>();
  for (const group of reportGroups) {
    const latestReport = group[0];
    if (latestReport) reportsByComment.set(latestReport.commentId, group);
  }

  const commentIds = new Set(comments.map((comment) => comment.id));
  const rows: CommentReviewRow[] = comments.map((comment) => ({
    ...comment,
    reports: reportsByComment.get(comment.id) ?? [],
    reportOnly: false,
  }));

  for (const group of reportGroups) {
    const report = group[0];
    if (!report || commentIds.has(report.commentId)) continue;

    rows.push({
      id: report.commentId,
      content: report.commentContent,
      status: report.commentStatus,
      aiScore: null,
      aiCategory: report.commentAiCategory,
      modSource: report.commentModSource,
      moderatorName: report.moderatorName,
      moderatorIsOwner: report.moderatorIsOwner,
      username: report.commentUsername,
      postTitle: report.postTitle,
      createdAt: null,
      reports: group,
      reportOnly: true,
    });
  }

  return rows.sort((a, b) => {
    const aPending = a.reports.some((report) => report.status === "pending");
    const bPending = b.reports.some((report) => report.status === "pending");
    if (aPending !== bPending) return aPending ? -1 : 1;

    const aReported = a.reports.length > 0;
    const bReported = b.reports.length > 0;
    if (aReported !== bReported) return aReported ? -1 : 1;
    if (!aReported || !bReported) return 0;

    return new Date(b.reports[0].createdAt).getTime() - new Date(a.reports[0].createdAt).getTime();
  });
}
