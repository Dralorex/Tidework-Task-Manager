"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { undoDeleteTaskAction } from "@/app/actions/tasks";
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

const UNDO_MS = 8000;

type DeletedTaskNotice = {
  taskId: string;
  workspaceId: string;
  name: string;
};

export function WorkspaceTaskList({
  workspaceId,
  userId,
  canEdit,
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
  const [undoNotice, setUndoNotice] = useState<DeletedTaskNotice | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    function onDeleted(event: Event) {
      const detail = (event as CustomEvent<DeletedTaskNotice>).detail;
      if (!detail || detail.workspaceId !== workspaceId) return;
      setHiddenIds((current) =>
        current.includes(detail.taskId) ? current : [...current, detail.taskId],
      );
      setUndoError(null);
      setUndoNotice(detail);
    }
    window.addEventListener("rowgon-task-deleted", onDeleted);
    return () => window.removeEventListener("rowgon-task-deleted", onDeleted);
  }, [workspaceId]);

  useEffect(() => {
    if (!undoNotice) return;
    const timer = window.setTimeout(() => setUndoNotice(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undoNotice]);

  const visibleTasks = tasks.filter((task) => !hiddenIds.includes(task.id));
  const { sortMode, setSortMode, modes, sorted } = useChipAwareTaskSort(
    visibleTasks,
    urgencyChips,
  );

  function undoDelete() {
    if (!undoNotice) return;
    const notice = undoNotice;
    setUndoError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", notice.workspaceId);
      fd.set("taskId", notice.taskId);
      try {
        const result = await undoDeleteTaskAction(null, fd);
        if (result && !result.ok) {
          setUndoError(result.error);
          return;
        }
      } catch {
        setUndoError("Couldn’t restore that task.");
        return;
      }
      setHiddenIds((current) => current.filter((id) => id !== notice.taskId));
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
        sorted.length === 0 ? (
          <Link
            href={reviewEmptyHref ?? `/app/w/${workspaceId}`}
            className="text-sm font-medium text-[color:var(--tide-mid)] underline-offset-2 hover:underline"
          >
            All tasks have been reviewed! Go back to Main Folders?
          </Link>
        ) : (
          <ul className="space-y-3">
            {sorted.map((task) => (
              <WorkspaceTaskRow
                key={task.id}
                workspaceId={workspaceId}
                userId={userId}
                canEdit={canEdit}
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
          className="fixed bottom-4 left-1/2 z-[220] flex w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 items-center justify-between gap-3 rounded-xl border border-[color:var(--panel-border)] bg-[color:var(--menu-bg)] px-4 py-3 shadow-lg"
        >
          <p className="min-w-0 text-sm text-[#0A3D45]">
            Deleted “{undoNotice.name}”.
            {undoError ? (
              <span className="mt-1 block text-xs text-[#9b2f22]">{undoError}</span>
            ) : null}
          </p>
          <button
            type="button"
            className="tide-btn-secondary shrink-0 text-xs"
            disabled={pending}
            onClick={undoDelete}
          >
            {pending ? "Restoring…" : "Undo"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
