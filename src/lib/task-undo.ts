import type { Role, TaskStatus } from "@/generated/prisma/client";

function isAdminPlus(role: Role) {
  return role === "OWNER" || role === "ADMIN";
}

/** Approval undo needs review authority. The person who completed can undo their own complete. */
export function canUndoCompleteTask(opts: {
  role: Role;
  canReviewGrant: boolean;
  completedById: string | null;
  userId: string;
  completedFromStatus: TaskStatus | string | null;
}): boolean {
  if (opts.completedById && opts.completedById === opts.userId) return true;
  if (opts.completedFromStatus === "IN_REVIEW") {
    return isAdminPlus(opts.role) || opts.canReviewGrant;
  }
  return isAdminPlus(opts.role) || opts.canReviewGrant;
}

export function restoreCompletedStatus(opts: {
  completedFromStatus: TaskStatus | string | null;
  assigneeId: string | null;
}): TaskStatus {
  if (
    opts.completedFromStatus === "IN_REVIEW" ||
    opts.completedFromStatus === "CLAIMED" ||
    opts.completedFromStatus === "OPEN"
  ) {
    return opts.completedFromStatus;
  }
  return opts.assigneeId ? "CLAIMED" : "OPEN";
}

export function canUndoDeleteTask(opts: { canFolderAdmin: boolean }) {
  return opts.canFolderAdmin;
}

export const TASK_UNDO_WINDOW_MS = 15_000;

export function undoWindowOpen(at: Date, now = Date.now()) {
  return now - at.getTime() <= TASK_UNDO_WINDOW_MS;
}

export function liveTaskVisible(deletedAt: Date | string | null | undefined) {
  return !deletedAt;
}
