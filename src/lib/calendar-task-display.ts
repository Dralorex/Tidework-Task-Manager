import type { TaskStatus } from "@/generated/prisma/client";

export function calendarTaskHref(task: {
  workspaceId: string;
  folderId: string;
  id: string;
}) {
  return `/app/w/${task.workspaceId}?folder=${task.folderId}&task=${task.id}`;
}

export function calendarTaskSourceLabel(task: {
  workspaceName: string;
  folderName: string;
  assigneeLabel: string | null;
  status: TaskStatus;
}) {
  const parts = [task.workspaceName, task.folderName];
  if (task.assigneeLabel) parts.push(task.assigneeLabel);
  if (task.status === "DONE") parts.push("Done");
  return parts.join(" · ");
}

export function taskVisibleOnCalendar(opts: {
  folderId: string;
  accessibleFolderIds: ReadonlySet<string>;
}) {
  return opts.accessibleFolderIds.has(opts.folderId);
}

/** Personal calendar shows only dated tasks the viewer claimed or was assigned. */
export function taskInPersonalCalendarScope(opts: {
  assigneeId: string | null;
  userId: string;
}) {
  return opts.assigneeId === opts.userId;
}

export function canMoveCalendarTask(opts: {
  canEdit: boolean;
}) {
  return opts.canEdit;
}
