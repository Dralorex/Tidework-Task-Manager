"use client";

import {
  TaskSortControls,
  useChipAwareTaskSort,
} from "@/app/components/task-sort-controls";
import type {
  AssignableMember,
  WorkspaceTaskData,
} from "@/app/components/workspace-task-row";
import { TaskStatusSections } from "@/app/components/task-status-sections";
import type { UrgencyChipPrefs } from "@/app/components/task-ui";
import type { FolderMoveOption } from "@/lib/folder-tree";

export function WorkspaceTaskList({
  workspaceId,
  userId,
  canEdit,
  isRoot,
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
}: {
  workspaceId: string;
  userId: string;
  canEdit: boolean;
  isRoot: boolean;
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

      <TaskStatusSections
        workspaceId={workspaceId}
        userId={userId}
        canEdit={canEdit}
        isRoot={isRoot}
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
    </div>
  );
}
