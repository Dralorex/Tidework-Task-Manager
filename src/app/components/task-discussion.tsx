"use client";

import { useRef, useState, useTransition } from "react";
import { loadOlderTaskCommentsAction } from "@/app/actions/task-detail";
import {
  deleteTaskCommentAction,
  editTaskCommentAction,
  postTaskCommentAction,
} from "@/app/actions/task-comments";
import { LocalTime } from "@/app/components/local-time";

export type TaskCommentView = {
  id: string;
  body: string;
  deleted: boolean;
  authorId: string;
  authorLabel: string;
  createdAt: string;
  edited: boolean;
};

export function TaskDiscussion({
  taskId,
  userId,
  canModerate,
  comments,
  hasMoreComments = false,
  olderCursor = null,
  onChanged,
  onCommentsChange,
}: {
  taskId: string;
  userId: string;
  canModerate: boolean;
  comments: TaskCommentView[];
  hasMoreComments?: boolean;
  olderCursor?: { createdAt: string; id: string } | null;
  onChanged: () => void;
  onCommentsChange?: (next: {
    comments: TaskCommentView[];
    hasMoreComments: boolean;
    olderCursor: { createdAt: string; id: string } | null;
  }) => void;
}) {
  const [body, setBody] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitLock = useRef(false);

  function loadOlder() {
    if (!olderCursor) return;
    setError(null);
    startTransition(async () => {
      const result = await loadOlderTaskCommentsAction(taskId, olderCursor);
      if (!result || !result.ok) {
          setError(result?.error ?? "Could not save that comment. Try again.");
        return;
      }
      onCommentsChange?.({
        comments: [...comments, ...result.comments],
        hasMoreComments: result.hasMoreComments,
        olderCursor: result.olderCursor,
      });
    });
  }

  function post() {
    if (submitLock.current) return;
    submitLock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const fd = new FormData();
        fd.set("taskId", taskId);
        fd.set("body", body);
        const result = await postTaskCommentAction(null, fd);
        if (!result || !result.ok) {
          setError(result?.error ?? "Could not save that comment. Try again.");
          return;
        }
        setBody("");
        try {
          onChanged();
        } catch {
          setSavedNote("Saved. Reload if the discussion does not update.");
        }
      } catch {
        setError("Could not post that comment. Try again.");
      } finally {
        submitLock.current = false;
      }
    });
  }

  function saveEdit(commentId: string) {
    if (submitLock.current) return;
    submitLock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const fd = new FormData();
        fd.set("commentId", commentId);
        fd.set("body", editBody);
        const result = await editTaskCommentAction(null, fd);
        if (!result || !result.ok) {
          setError(result?.error ?? "Could not save that comment. Try again.");
          return;
        }
        setEditingId(null);
        try {
          onChanged();
        } catch {
          setSavedNote("Saved. Reload if the discussion does not update.");
        }
      } catch {
        setError("Could not save that comment. Try again.");
      } finally {
        submitLock.current = false;
      }
    });
  }

  function remove(commentId: string) {
    if (submitLock.current) return;
    submitLock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const fd = new FormData();
        fd.set("commentId", commentId);
        const result = await deleteTaskCommentAction(null, fd);
        if (!result || !result.ok) {
          setError(result?.error ?? "Could not save that comment. Try again.");
          return;
        }
        try {
          onChanged();
        } catch {
          setSavedNote("Saved. Reload if the discussion does not update.");
        }
      } catch {
        setError("Could not delete that comment. Try again.");
      } finally {
        submitLock.current = false;
      }
    });
  }

  return (
    <section className="mt-3 rounded-xl border border-[#0A3D45]/10 bg-white/50 p-3">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/55">
        Discussion
      </h4>
      <p className="mt-1 text-[11px] text-[#0A3D45]/50">
        Text only. Use @username to mention someone.
      </p>
      <ul className="mt-2 max-h-56 space-y-2 overflow-y-auto">
        {comments.length === 0 ? (
          <li className="text-xs text-[#0A3D45]/55">No comments yet.</li>
        ) : (
          comments.map((comment) => {
            const own = comment.authorId === userId;
            return (
              <li key={comment.id} className="rounded-lg bg-[#0A3D45]/[0.03] px-2.5 py-2">
                <p className="text-[11px] text-[#0A3D45]/55">
                  <span className="font-semibold text-[#0A3D45]/75">{comment.authorLabel}</span>
                  {" · "}
                  <LocalTime value={comment.createdAt} style="history" />
                  {comment.edited && !comment.deleted ? " · edited" : ""}
                </p>
                {comment.deleted ? (
                  <p className="mt-1 text-sm italic text-[#0A3D45]/45">Comment deleted.</p>
                ) : editingId === comment.id ? (
                  <div className="mt-1 space-y-2">
                    <textarea
                      value={editBody}
                      onChange={(event) => setEditBody(event.target.value)}
                      className="tide-input min-h-16 text-sm"
                      maxLength={4000}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="tide-btn-primary text-xs"
                        disabled={pending}
                        onClick={() => saveEdit(comment.id)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="text-xs text-[#0A3D45]/65"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1 whitespace-pre-wrap text-sm text-[#0A3D45]">{comment.body}</p>
                )}
                {!comment.deleted && editingId !== comment.id ? (
                  <div className="mt-1 flex gap-2">
                    {own ? (
                      <button
                        type="button"
                        className="text-[11px] font-semibold text-[#0A3D45]/65"
                        onClick={() => {
                          setEditingId(comment.id);
                          setEditBody(comment.body);
                        }}
                      >
                        Edit
                      </button>
                    ) : null}
                    {own || canModerate ? (
                      <button
                        type="button"
                        className="text-[11px] font-semibold text-[#9b2f22]"
                        disabled={pending}
                        onClick={() => remove(comment.id)}
                      >
                        Delete
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })
        )}
      </ul>
      {hasMoreComments ? (
        <button
          type="button"
          className="mt-2 text-xs font-semibold text-[#0A3D45]/70 underline-offset-2 hover:underline"
          disabled={pending}
          onClick={loadOlder}
        >
          Load older comments
        </button>
      ) : null}
      <div className="mt-3 space-y-2">
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write a comment"
          className="tide-input min-h-16 text-sm"
          maxLength={4000}
        />
        {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
        {savedNote ? <p className="text-xs text-[#0A3D45]/70">{savedNote}</p> : null}
        <button
          type="button"
          className="tide-btn-secondary text-xs"
          disabled={pending || !body.trim()}
          onClick={post}
        >
          {pending ? "Posting…" : "Post comment"}
        </button>
      </div>
    </section>
  );
}
