/** Alert types whose title and body are about a task. */
const TASK_ALERT_TYPES = new Set([
  "TASK_ASSIGNED",
  "TASK_APPROVED",
  "TASK_REOPENED",
  "TASK_REVIEW",
  "TASK_UPDATED",
  "TASK_MENTION",
  "DEADLINE_SOON",
]);

/** Alert types that never carry a task's copy. Anything not listed is hidden. */
const NON_TASK_ALERT_TYPES = new Set([
  "BIRTHDAY_SHARE_PROMPT",
  "BIRTHDAY_TODAY",
  "CHAT_MENTION",
  "CHAT_MESSAGE",
  "DM_REQUEST",
  "FRIEND_ACCEPTED",
  "FRIEND_REQUEST",
  "ROLE_CHANGED",
  "WEEKLY_DIGEST",
  "WORKSPACE_BIRTHDAY_DECISION",
  "WORKSPACE_BIRTHDAY_REQUEST",
  "WORKSPACE_INVITE",
]);

export function isKnownAlertType(type: string) {
  return TASK_ALERT_TYPES.has(type) || NON_TASK_ALERT_TYPES.has(type);
}

/** Task-linked alerts keep their title and body only when the live task is still visible. */
export function notificationNeedsTaskCopyCheck(opts: {
  type: string;
  taskId?: string | null;
  carriesTaskCopy?: boolean;
}): boolean {
  if (opts.taskId != null && opts.taskId !== "") return true;
  if (opts.carriesTaskCopy) return true;
  return !NON_TASK_ALERT_TYPES.has(opts.type);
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
