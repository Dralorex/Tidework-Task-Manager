import type { Role, TaskStatus } from "@/generated/prisma/client";

function isAdminPlus(role: Role) {
  return role === "OWNER" || role === "ADMIN";
}

/** Editors and members send claimed work for review unless the owner turns that off. */
export function defaultMustSendApproval(role: Role): boolean {
  return role === "EDITOR" || role === "MEMBER";
}

/**
 * One-step Complete without review.
 * Admin+ may do this by default. Editors and members submit for review
 * unless the owner enables auto-complete (`mustSendApproval` false).
 * A solo claimer who can review still auto-approves.
 * OPEN tasks that are not claimed cannot be finished in one step by anyone below admin.
 */
export function canCompleteOwnTask(opts: {
  role: Role;
  mustSendApproval: boolean;
  memberCount: number;
  canReviewFolder: boolean;
  assigneeId: string | null;
  userId: string;
  status: TaskStatus | string;
}): boolean {
  if (opts.assigneeId !== opts.userId) return false;
  if (opts.status !== "CLAIMED" && opts.status !== "OPEN") return false;

  const adminPlus = isAdminPlus(opts.role);
  const soloReviewer = opts.memberCount === 1 && opts.canReviewFolder;
  if (opts.status === "OPEN" && !adminPlus && !soloReviewer) return false;
  if (soloReviewer) return true;

  if (opts.mustSendApproval) return false;
  if (adminPlus) return true;
  return opts.status === "CLAIMED";
}
