"use client";

import Link from "next/link";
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
  const { sortMode, setSortMode, modes, sorted } = useChipAwareTaskSort(
    tasks,
    urgencyChips,
  );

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
    </div>
  );
}
