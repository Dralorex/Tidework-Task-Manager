"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { undoCompleteTaskAction, undoDeleteTaskAction } from "@/app/actions/tasks";
import {
  TaskSortControls,
  useChipAwareTaskSort,
} from "@/app/components/task-sort-controls";
import {
  WorkspaceTaskRow,
  type AssignableMember,
  type WorkspaceTaskData,
} from "@/app/components/workspace-task-row";
import { TaskStatusSections } from "@/app/components/task-status-sections";
import type { UrgencyChipPrefs } from "@/app/components/task-ui";
import type { FolderMoveOption } from "@/lib/folder-tree";
import {
  TASK_UPDATED_EVENT,
  type TaskLivePatch,
} from "@/lib/task-live-update";
import { TASK_UNDO_WINDOW_MS } from "@/lib/task-undo";

const UNDO_MS = TASK_UNDO_WINDOW_MS;

type UndoNotice = {
  kind: "delete" | "complete";
  taskId: string;
  workspaceId: string;
  name: string;
};

export function WorkspaceTaskList({
  workspaceId,
  userId,
  canEdit,
  canModerateDiscussion = false,
  mustSendApproval = true,
  completeRole = "MEMBER",
  memberCount = 0,
  isRoot,
  folderId = null,
  tasks,
  publicTagOptions = [],
  privateTagOptions = [],
  urgencyChips,
  assignableMembers = [],
  moveOptions = [],
  emptyMessage,
  showRecurrenceChip = true,
  showTaskHistory = true,
  focusTaskId,
  listVersion = 0,
  reviewOnly = false,
  reviewEmptyHref,
}: {
  workspaceId: string;
  userId: string;
  canEdit: boolean;
  canModerateDiscussion?: boolean;
  mustSendApproval?: boolean;
  completeRole?: import("@/generated/prisma/client").Role;
  memberCount?: number;
  isRoot: boolean;
  folderId?: string | null;
  tasks: WorkspaceTaskData[];
  publicTagOptions?: string[];
  privateTagOptions?: string[];
  urgencyChips?: UrgencyChipPrefs;
  assignableMembers?: AssignableMember[];
  moveOptions?: FolderMoveOption[];
  emptyMessage?: string;
  showRecurrenceChip?: boolean;
  showTaskHistory?: boolean;
  focusTaskId?: string;
  listVersion?: number;
  /** Needs Review: one sorted list, no status sections. */
  reviewOnly?: boolean;
  reviewEmptyHref?: string;
}) {
  const router = useRouter();
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [livePatches, setLivePatches] = useState<Record<string, TaskLivePatch>>(
    {},
  );
  const [undoNotice, setUndoNotice] = useState<UndoNotice | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    function onUpdated(event: Event) {
      const detail = (event as CustomEvent<TaskLivePatch>).detail;
      if (!detail || detail.workspaceId !== workspaceId) return;
      setLivePatches((current) => ({
        ...current,
        [detail.taskId]: { ...current[detail.taskId], ...detail },
      }));
    }
    window.addEventListener(TASK_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(TASK_UPDATED_EVENT, onUpdated);
  }, [workspaceId]);

  useEffect(() => {
    function onDeleted(event: Event) {
      const detail = (event as CustomEvent<Omit<UndoNotice, "kind">>).detail;
      if (!detail || detail.workspaceId !== workspaceId) return;
      setHiddenIds((current) =>
        current.includes(detail.taskId) ? current : [...current, detail.taskId],
      );
      setUndoError(null);
      setUndoNotice({ ...detail, kind: "delete" });
    }
    function onCompleted(event: Event) {
      const detail = (event as CustomEvent<Omit<UndoNotice, "kind">>).detail;
      if (!detail || detail.workspaceId !== workspaceId) return;
      setUndoError(null);
      setUndoNotice({ ...detail, kind: "complete" });
    }
    window.addEventListener("rowgon-task-deleted", onDeleted);
    window.addEventListener("rowgon-task-completed", onCompleted);
    return () => {
      window.removeEventListener("rowgon-task-deleted", onDeleted);
      window.removeEventListener("rowgon-task-completed", onCompleted);
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!undoNotice) return;
    const timer = window.setTimeout(() => setUndoNotice(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undoNotice]);

  const visibleTasks = tasks
    .filter((task) => !hiddenIds.includes(task.id))
    .map((task) => {
      const patch = livePatches[task.id];
      if (!patch) return task;
      const nameCaughtUp = patch.name == null || patch.name === task.name;
      const statusCaughtUp =
        patch.status == null || patch.status === task.status;
      if (nameCaughtUp && statusCaughtUp) return task;
      return {
        ...task,
        name: patch.name ?? task.name,
        status: patch.status ?? task.status,
        lastSendBackReason:
          patch.lastSendBackReason === undefined
            ? task.lastSendBackReason
            : patch.lastSendBackReason,
      };
    });
  const { sortMode, setSortMode, modes, sorted } = useChipAwareTaskSort(
    visibleTasks,
    urgencyChips,
  );
  const reviewTasks = reviewOnly
    ? sorted.filter((task) => task.status === "IN_REVIEW")
    : sorted;

  function undoNoticeAction() {
    if (!undoNotice) return;
    const notice = undoNotice;
    setUndoError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", notice.workspaceId);
      fd.set("taskId", notice.taskId);
      try {
        const result =
          notice.kind === "complete"
            ? await undoCompleteTaskAction(null, fd)
            : await undoDeleteTaskAction(null, fd);
        if (!result || !result.ok) {
          setUndoError(result?.error ?? "Couldn’t undo that.");
          return;
        }
      } catch {
        setUndoError(
          notice.kind === "complete"
            ? "Couldn’t undo that completion."
            : "Couldn’t restore that task.",
        );
        return;
      }
      if (notice.kind === "delete") {
        setHiddenIds((current) => current.filter((id) => id !== notice.taskId));
      }
      setUndoNotice(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <TaskSortControls
        modes={modes}
        sortMode={sortMode}
        onChange={setSortMode}
      />

      {reviewOnly ? (
        reviewTasks.length === 0 ? (
          <Link
            href={reviewEmptyHref ?? `/app/w/${workspaceId}`}
            className="text-sm font-medium text-[color:var(--tide-mid)] underline-offset-2 hover:underline"
          >
            All tasks have been reviewed! Go back to Main Folders?
          </Link>
        ) : (
          <ul className="space-y-3">
            {reviewTasks.map((task) => (
              <WorkspaceTaskRow
                key={task.id}
                workspaceId={workspaceId}
                userId={userId}
                canEdit={canEdit}
                canModerateDiscussion={canModerateDiscussion}
                mustSendApproval={mustSendApproval}
                completeRole={completeRole}
                memberCount={memberCount}
                isRoot={isRoot}
                task={task}
                publicTagOptions={publicTagOptions}
                privateTagOptions={privateTagOptions}
                urgencyChips={urgencyChips}
                assignableMembers={assignableMembers}
                moveOptions={moveOptions}
                showRecurrenceChip={showRecurrenceChip}
                showTaskHistory={showTaskHistory}
                autoOpen={task.id === focusTaskId}
                listVersion={listVersion}
              />
            ))}
          </ul>
        )
      ) : (
      <TaskStatusSections
        workspaceId={workspaceId}
        userId={userId}
        canEdit={canEdit}
        canModerateDiscussion={canModerateDiscussion}
        mustSendApproval={mustSendApproval}
        completeRole={completeRole}
        memberCount={memberCount}
        isRoot={isRoot}
        folderId={isRoot ? null : folderId}
        tasks={sorted}
        publicTagOptions={publicTagOptions}
        privateTagOptions={privateTagOptions}
        urgencyChips={urgencyChips}
        assignableMembers={assignableMembers}
        moveOptions={moveOptions}
        emptyMessage={emptyMessage}
        showRecurrenceChip={showRecurrenceChip}
        showTaskHistory={showTaskHistory}
        focusTaskId={focusTaskId}
        listVersion={listVersion}
      />
      )}

      {undoNotice ? (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-[220] w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-[color:var(--panel-border)] bg-[color:var(--menu-bg)] shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <p className="min-w-0 text-sm text-[#0A3D45]">
              {undoNotice.kind === "complete" ? "Completed" : "Deleted"} “{undoNotice.name}”.
              {undoError ? (
                <span className="mt-1 block text-xs text-[#9b2f22]">{undoError}</span>
              ) : null}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className="tide-btn-secondary text-xs"
                disabled={pending}
                onClick={undoNoticeAction}
              >
                {pending ? "Undoing…" : "Undo"}
              </button>
              <button
                type="button"
                className="text-xs font-semibold text-[#0A3D45]/70 underline-offset-2 hover:underline"
                disabled={pending}
                onClick={() => {
                  setUndoError(null);
                  setUndoNotice(null);
                }}
              >
                Skip
              </button>
            </div>
          </div>
          <div
            key={`${undoNotice.kind}:${undoNotice.taskId}`}
            className="rowgon-undo-countdown h-1 bg-[color:var(--tide-mid)]"
            style={{ animationDuration: `${TASK_UNDO_WINDOW_MS}ms` }}
            aria-hidden
          />
        </div>
      ) : null}
    </div>
  );
}
