import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { fetchWithAuth, useAuth } from "../hooks/useAuth";

type CommentItem = {
  id: string;
  content: string;
  createdAt: string;
  user: { username: string };
};

async function fetchComments(targetSlug: string): Promise<CommentItem[]> {
  const response = await fetch(`/api/comments?targetType=post&targetSlug=${encodeURIComponent(targetSlug)}`);
  if (!response.ok) throw new Error("加载评论失败");
  return response.json();
}

export function Comments({ targetSlug }: { targetType: "post"; targetSlug: string }) {
  const { isAuthenticated, login, user } = useAuth();
  const isAdmin = user?.role === "admin";
  const queryClient = useQueryClient();
  const [content, setContent] = useState("");
  const [pendingDelete, setPendingDelete] = useState<CommentItem | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const queryKey = ["comments", "post", targetSlug];
  const query = useQuery({ queryKey, queryFn: () => fetchComments(targetSlug) });
  const createMutation = useMutation({
    mutationFn: async () => {
      const response = await fetchWithAuth("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "post", targetSlug, content }),
      });
      if (!response.ok) throw new Error("评论失败");
      return response.json();
    },
    onSuccess: async () => {
      setContent("");
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const deleteMutation = useMutation({
    mutationFn: async (commentId: string) => {
      const response = await fetchWithAuth(`/api/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message || "删除评论失败");
      }
      return response.json();
    },
    onMutate: async (commentId) => {
      await queryClient.cancelQueries({ queryKey });
      const previousComments = queryClient.getQueryData<CommentItem[]>(queryKey);
      if (previousComments) {
        queryClient.setQueryData<CommentItem[]>(
          queryKey,
          previousComments.filter((comment) => comment.id !== commentId),
        );
      }
      return { previousComments };
    },
    onError: (_error, _commentId, context) => {
      if (context?.previousComments) {
        queryClient.setQueryData(queryKey, context.previousComments);
      }
    },
    onSuccess: () => {
      setPendingDelete(null);
    },
  });

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;

    if (isAdmin && pendingDelete && !dialog.open) {
      dialog.showModal();
    } else if ((!isAdmin || !pendingDelete) && dialog.open) {
      dialog.close();
    }
  }, [isAdmin, pendingDelete]);

  return (
    <section className="comments-section">
      <span className="eyebrow">DISCUSSION</span>
      <h2>评论 · {query.data?.length ?? 0}</h2>
      {isAuthenticated ? (
        <form
          className="comment-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (content.trim()) createMutation.mutate();
          }}
        >
          <label htmlFor="comment-content">留下你的想法</label>
          <textarea
            id="comment-content"
            required
            value={content}
            placeholder="认真又友善地说点什么…"
            onChange={(event) => setContent(event.target.value)}
          />
          <div>
            <button className="button primary" type="submit" disabled={createMutation.isPending}>
              发布评论
            </button>
          </div>
        </form>
      ) : (
        <div className="alert">
          登录后可发表评论{" "}
          <button className="text-button" type="button" onClick={login}>
            GitHub 登录
          </button>
        </div>
      )}
      <div className="comment-list">
        {query.data?.map((comment) => (
          <article className="comment-card" key={comment.id}>
            <header>
              <div className="comment-meta">
                <strong>{comment.user.username}</strong>
                <span className="note-date">{new Date(comment.createdAt).toLocaleString("zh-CN")}</span>
              </div>
              {isAdmin && (
                <button
                  className="text-button comment-delete-trigger"
                  type="button"
                  aria-label={`删除 ${comment.user.username} 的评论`}
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    deleteMutation.reset();
                    setPendingDelete(comment);
                  }}
                >
                  删除
                </button>
              )}
            </header>
            <p>{comment.content}</p>
          </article>
        ))}
      </div>
      <dialog
        className="comment-delete-dialog"
        ref={deleteDialogRef}
        aria-labelledby="comment-delete-title"
        aria-describedby="comment-delete-description"
        onCancel={(event) => {
          if (deleteMutation.isPending) event.preventDefault();
        }}
        onClose={() => {
          setPendingDelete(null);
          deleteMutation.reset();
        }}
      >
        <h2 id="comment-delete-title">删除这条评论？</h2>
        <p id="comment-delete-description">
          将删除 {pendingDelete?.user.username ?? "该用户"} 的评论，此操作无法撤销。
        </p>
        {deleteMutation.isError && <p className="comment-delete-error" role="alert">{deleteMutation.error.message}</p>}
        <div className="comment-delete-actions">
          <button
            className="button ghost"
            type="button"
            autoFocus
            disabled={deleteMutation.isPending}
            onClick={() => setPendingDelete(null)}
          >
            取消
          </button>
          <button
            className="button danger"
            type="button"
            disabled={deleteMutation.isPending || !pendingDelete}
            onClick={() => pendingDelete && deleteMutation.mutate(pendingDelete.id)}
          >
            {deleteMutation.isPending ? "删除中…" : "确定删除"}
          </button>
        </div>
      </dialog>
    </section>
  );
}
