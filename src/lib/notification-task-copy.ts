/** Task-linked alerts keep their title and body only when the live task is still visible. */
export function notificationNeedsTaskCopyCheck(opts: {
  type: string;
  taskId?: string | null;
  carriesTaskCopy?: boolean;
}): boolean {
  if (opts.taskId != null && opts.taskId !== "") return true;
  if (opts.carriesTaskCopy) return true;
  return opts.type.startsWith("TASK_") || opts.type === "DEADLINE_SOON";
}

/** Task alerts keep their title and body only when the live task is still visible. */
export function notificationShowsTaskCopy(opts: {
  taskId?: string | null;
  task: { deletedAt: Date | string | null; folderId: string } | null;
  canSeeFolder: boolean;
  taskAlert?: boolean;
}): boolean {
  if (opts.taskId == null || opts.taskId === "") return false;
  if (!opts.task || opts.task.deletedAt) return false;
  return opts.canSeeFolder;
}

export const HIDDEN_TASK_NOTIFICATION_TITLE = "Task update";
export const HIDDEN_TASK_NOTIFICATION_BODY =
  "This task is no longer available.";
