"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { cookies } from "next/headers";
import {
  pushAlertInboxForUsers,
  pushRefreshForUsers,
} from "@/lib/ably-server";
import {
  archiveUpdateData,
  isArchived,
  parseArchiveForm,
  unarchiveUpdateData,
} from "@/lib/archive";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  canCreatePublicTags,
  canEditContent,
  canManagePeople,
  requireMembership,
} from "@/lib/permissions";
import {
  assertFolderPermission,
  folderTreeAlwaysAccessible,
  loadMembershipFolderAccess,
} from "@/lib/folder-access";
import {
  canAccessFolder,
  canDeleteTask,
  canEditTask,
  canFolderPermission,
  folderIsOpen,
  type FolderPermission,
} from "@/lib/folder-permissions";
import { canCompleteOwnTask } from "@/lib/task-complete";
import {
  claimedPeerMoveDenied,
  claimedPeerMutationDenied,
  lockedTaskMutationDenied,
} from "@/lib/locked-task-mutation";
import {
  canUndoCompleteTask,
  canUndoDeleteTask,
  CLEARED_COMPLETION_STATE,
  restoreCompletedStatus,
  spawnedInstanceSafeToRemove,
  TASK_UNDO_WINDOW_MS,
} from "@/lib/task-undo";
import { recordTaskActivity } from "@/lib/task-activity";
import { spawnNextRecurringTask } from "@/lib/recurrence";
import type { Role, TaskPriority } from "@/generated/prisma/client";
import type { ActionResult } from "@/app/actions/auth";
import { personLabel } from "@/lib/utils";
import { parseTagNames } from "@/lib/tags";
import { isTaskPriority } from "@/lib/urgency";
import { markWorkspaceActivity } from "@/lib/workspace-activity";
import { parseDateOnly, zonedDayKey } from "@/lib/calendar-date";
import { parseQuickAddDate } from "@/lib/quick-add-date";
import { resolveUserTimeZone } from "@/lib/user-timezone";

function touched(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
  void markWorkspaceActivity(workspaceId);
}

async function retireUntouchedSpawn(opts: {
  workspaceId: string;
  spawnedTaskId: string | null;
}): Promise<"removed" | "kept" | "missing"> {
  if (!opts.spawnedTaskId) return "missing";
  const spawned = await prisma.task.findFirst({
    where: {
      id: opts.spawnedTaskId,
      workspaceId: opts.workspaceId,
      deletedAt: null,
    },
    select: {
      id: true,
      assigneeId: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!spawned) return "missing";
  if (!spawnedInstanceSafeToRemove(spawned)) return "kept";
  const removed = await prisma.task.updateMany({
    where: {
      id: spawned.id,
      workspaceId: opts.workspaceId,
      deletedAt: null,
      status: spawned.status,
      assigneeId: spawned.assigneeId,
      updatedAt: spawned.updatedAt,
    },
    data: { deletedAt: new Date() },
  });
  if (removed.count !== 1) return "kept";
  return "removed";
}

async function requireTaskFolderAccess(
  workspaceId: string,
  membershipId: string,
  folderId: string,
  membershipRole?: Role | null,
  permission: FolderPermission = "view",
): Promise<ActionResult | null> {
  const access = await assertFolderPermission({
    workspaceId,
    folderId,
    membershipId,
    membershipRole,
    permission,
  });
  if (!access.ok) return access;
  return null;
}

async function requireFolderAdmin(
  workspaceId: string,
  membershipId: string,
  folderId: string,
  membershipRole?: Role | null,
): Promise<ActionResult | null> {
  return requireTaskFolderAccess(
    workspaceId,
    membershipId,
    folderId,
    membershipRole,
    "admin",
  );
}

async function requireTaskCreateAccess(
  workspaceId: string,
  membershipId: string,
  folderId: string,
  membershipRole?: Role | null,
): Promise<ActionResult | null> {
  const access = await loadMembershipFolderAccess({
    workspaceId,
    membershipId,
    membershipRole,
  });
  if (
    !access.byId.has(folderId) ||
    !canAccessFolder(folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: false, error: "Folder not found." };
  }
  if (
    !canFolderPermission(
      folderId,
      access.byId,
      access.userRoleIds,
      "claim",
      { membershipRole: access.membershipRole },
    )
  ) {
    return { ok: false, error: "You can’t claim tasks in this folder." };
  }
  return null;
}

async function requireTaskEditAccess(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
}): Promise<ActionResult | null> {
  const access = await loadMembershipFolderAccess({
    workspaceId: opts.workspaceId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
  });
  if (
    !access.byId.has(opts.folderId) ||
    !canAccessFolder(opts.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: false, error: "Task not found." };
  }
  if (
    !canEditTask(opts.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
      userId: opts.userId,
      createdById: opts.createdById,
    })
  ) {
    return { ok: false, error: "You can’t edit this task." };
  }
  return null;
}

async function requireLockedTaskMutation(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
  status: string;
}): Promise<ActionResult | null> {
  const error = await lockedTaskMutationDenied(opts);
  return error ? { ok: false, error } : null;
}

async function requireClaimedPeerMutation(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
  assigneeId: string | null;
  status: string;
}): Promise<ActionResult | null> {
  const error = await claimedPeerMutationDenied(opts);
  return error ? { ok: false, error } : null;
}

type MembershipStamp = {
  id: string;
  role: string;
  updatedAt: Date;
};

async function taskWriteGuard(
  task: {
    id: string;
    status: string;
    assigneeId: string | null;
    folderId: string;
  },
  folderUpdatedAt: Date | null,
  membership?: MembershipStamp | null,
) {
  return {
    id: task.id,
    status: task.status as never,
    assigneeId: task.assigneeId,
    folderId: task.folderId,
    deletedAt: null,
    folder: { updatedAt: folderUpdatedAt ?? new Date(0) },
    ...(membership
      ? {
          workspace: {
            memberships: {
              some: {
                id: membership.id,
                role: membership.role as never,
                updatedAt: membership.updatedAt,
              },
            },
          },
        }
      : {}),
  };
}

async function writeTaskIfUnchanged(
  task: {
    id: string;
    status: string;
    assigneeId: string | null;
    folderId: string;
  },
  data: Record<string, unknown>,
  folderUpdatedAt: Date | null,
  membership?: MembershipStamp | null,
) {
  const updated = await prisma.task.updateMany({
    where: await taskWriteGuard(task, folderUpdatedAt, membership),
    data,
  });
  return updated.count === 1;
}

async function mutateIfTaskUnchanged(
  task: {
    id: string;
    status: string;
    assigneeId: string | null;
    folderId: string;
  },
  folderUpdatedAt: Date | null,
  write: (tx: Prisma.TransactionClient) => Promise<void>,
  membership?: MembershipStamp | null,
) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${task.id} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${task.folderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "FolderRole" WHERE "folderId" = ${task.folderId} FOR UPDATE`;
    if (membership) {
      await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    }
    const fresh = await tx.task.findFirst({
      where: await taskWriteGuard(task, folderUpdatedAt, membership),
      select: { id: true },
    });
    if (!fresh) return false;
    await write(tx);
    return true;
  });
}

async function membershipOrHidden(
  workspaceId: string,
  userId: string,
  error: string,
) {
  try {
    return { ok: true as const, membership: await requireMembership(workspaceId, userId) };
  } catch {
    return { ok: false as const, error };
  }
}

async function membershipStillCurrent(membership: {
  id: string;
  role: string;
  updatedAt: Date;
}) {
  const fresh = await prisma.membership.findUnique({
    where: { id: membership.id },
    select: { role: true, updatedAt: true },
  });
  return Boolean(
    fresh &&
      fresh.role === membership.role &&
      fresh.updatedAt.getTime() === membership.updatedAt.getTime(),
  );
}

async function readFolderUpdatedAt(folderId: string) {
  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
    select: { updatedAt: true },
  });
  return folder?.updatedAt ?? null;
}

const TASK_CHANGED = {
  ok: false as const,
  error: "This task changed. Reload and try again.",
};

async function requireAssigneeWriteAccess(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
}): Promise<ActionResult | null> {
  const viewDenied = await requireTaskFolderAccess(
    opts.workspaceId,
    opts.membershipId,
    opts.folderId,
    opts.membershipRole,
  );
  // Same answer as a task id that does not exist.
  if (viewDenied) return { ok: false, error: "Task not found." };
  if (opts.membershipRole && canManagePeople(opts.membershipRole)) return null;
  // Under an alwaysAccessible folder, creating a task grants nothing.
  if (
    opts.createdById === opts.userId &&
    !(await folderTreeAlwaysAccessible(opts.folderId))
  ) {
    return null;
  }
  const claim = await assertFolderPermission({
    workspaceId: opts.workspaceId,
    folderId: opts.folderId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
    permission: "claim",
  });
  if (claim.ok) return null;
  return { ok: false, error: "You can’t claim tasks in this folder." };
}

async function requireTaskDeleteAccess(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
}): Promise<ActionResult | null> {
  const access = await loadMembershipFolderAccess({
    workspaceId: opts.workspaceId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
  });
  if (
    !access.byId.has(opts.folderId) ||
    !canAccessFolder(opts.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: false, error: "Task not found." };
  }
  if (
    !canDeleteTask(opts.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
      userId: opts.userId,
      createdById: opts.createdById,
    })
  ) {
    return { ok: false, error: "You can’t delete this task." };
  }
  return null;
}

export async function createFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const parentRaw = String(formData.get("parentId") ?? "").trim();
  const parentId = parentRaw || null;

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;
  if (!canEditContent(membership.role) && !parentId) {
    return { ok: false, error: "Members can’t create folders." };
  }

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to add folders.",
    };
  }

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Folder needs a name." };

  let parent:
    | (Awaited<ReturnType<typeof prisma.folder.findFirst>> & {
        requiredRoles: Array<{
          roleId: string;
          canView: boolean;
          canClaim: boolean;
          canReview: boolean;
          canAdmin: boolean;
        }>;
      })
    | null = null;
  if (parentId) {
    parent = await prisma.folder.findFirst({
      where: { id: parentId, workspaceId },
      include: { requiredRoles: true },
    });
    // Missing and hidden parents answer alike, before anything about the
    // folder (such as being archived) is said.
    const unseen = await requireTaskFolderAccess(
      workspaceId,
      membership.id,
      parentId,
      membership.role,
    );
    if (!parent || unseen) return { ok: false, error: "Parent folder not found." };
    if (isArchived(parent)) {
      return { ok: false, error: "That folder is archived. Restore it first." };
    }
    const denied = await requireFolderAdmin(
      workspaceId,
      membership.id,
      parentId,
      membership.role,
    );
    if (denied) return denied;
  }

  const canSetAccess = canManagePeople(membership.role);
  let hideFromUnauthorized =
    canSetAccess && String(formData.get("hideFromUnauthorized") ?? "") === "1";
  const alwaysVisible =
    canSetAccess && String(formData.get("alwaysVisible") ?? "") === "1";
  let alwaysAccessible =
    canSetAccess && String(formData.get("alwaysAccessible") ?? "") === "1";

  const roleIds: string[] = [];
  if (canSetAccess) {
    const roleNames = String(formData.get("roles") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (roleNames.length > 0) {
      const roles = await prisma.workspaceRole.findMany({
        where: { workspaceId },
        select: { id: true, name: true },
      });
      const byName = new Map(
        roles.map((r) => [r.name.toLowerCase(), r.id] as const),
      );
      const unresolved: string[] = [];
      for (const label of roleNames) {
        const id = byName.get(label.toLowerCase());
        if (!id) unresolved.push(label);
        else if (!roleIds.includes(id)) roleIds.push(id);
      }
      if (unresolved.length > 0) {
        return {
          ok: false,
          error: `Unknown role${unresolved.length === 1 ? "" : "s"}: ${unresolved.join(", ")}.`,
        };
      }
    }
  }

  const adminExplicitAccess =
    canSetAccess && (roleIds.length > 0 || alwaysAccessible);
  let inheritedGrants: Array<{
    roleId: string;
    canView: boolean;
    canClaim: boolean;
    canReview: boolean;
    canAdmin: boolean;
  }> = [];
  if (parent && !adminExplicitAccess) {
    const parentOpen =
      !parent.alwaysAccessible &&
      folderIsOpen({
        grants: parent.requiredRoles,
        requiredRoleIds: parent.requiredRoles
          .filter((row) => row.canView)
          .map((row) => row.roleId),
        hideFromUnauthorized: parent.hideFromUnauthorized,
      });
    if (!parentOpen) {
      hideFromUnauthorized =
        parent.alwaysAccessible ||
        parent.hideFromUnauthorized ||
        parent.requiredRoles.length > 0;
      alwaysAccessible = parent.alwaysAccessible;
      inheritedGrants = parent.requiredRoles.map((row) => ({
        roleId: row.roleId,
        canView: row.canView,
        canClaim: row.canClaim,
        canReview: row.canReview,
        canAdmin: row.canAdmin,
      }));
    }
  }

  const createdGrants =
    inheritedGrants.length > 0
      ? inheritedGrants
      : roleIds.map((roleId) => ({
          roleId,
          canView: true,
          canClaim: String(formData.get("grantClaim") ?? "1") !== "0",
          canReview: String(formData.get("grantReview") ?? "") === "1",
          canAdmin: String(formData.get("grantAdmin") ?? "") === "1",
        }));

  let confirmRequired = false;
  let confirmLosers: string[] = [];
  if (
    parent &&
    adminExplicitAccess &&
    (createdGrants.length > 0 || alwaysAccessible)
  ) {
    if (alwaysAccessible && createdGrants.length === 0) {
      const parentRestricted =
        !parent.alwaysAccessible &&
        (parent.hideFromUnauthorized || parent.requiredRoles.length > 0);
      if (parentRestricted && canSetAccess) {
        const { folderGrantConfirmKey, folderGrantConfirmMatches } = await import(
          "@/lib/folder-grant-confirm"
        );
        const store = await cookies();
        const secret =
          store.get("rowgon_session")?.value ??
          store.get("tidework_session")?.value ??
          process.env.SESSION_SECRET ??
          process.env.AUTH_SECRET ??
          "";
        if (!secret) {
          return {
            ok: false,
            error: "Could not confirm this folder change. Sign in again.",
          };
        }
        confirmRequired = true;
        const confirmInput = {
          workspaceId,
          actorId: user.id,
          folderId: parent.id,
          grants: [],
          allOpen: false,
          alwaysAccessible: true,
          alwaysVisible: false,
          hideFromUnauthorized: true,
          losers: [],
          message: "always-child",
          folderUpdatedAt: parent.updatedAt.getTime(),
        };
        const confirmKey = folderGrantConfirmKey(confirmInput, secret);
        if (
          !folderGrantConfirmMatches(
            String(formData.get("confirmRestrict") ?? ""),
            confirmInput,
            secret,
          )
        ) {
          return {
            ok: false,
            needsConfirm: true,
            confirmKey,
            error:
              "This always-viewable folder sits under a restricted parent. Restricted ancestors still cap claim, review, and admin.",
          };
        }
      }
    }
  }
  if (parent && adminExplicitAccess && createdGrants.length > 0) {
    const { loadFolderAccessRows, localGrantForRole, minGrantFlags } =
      await import("@/lib/folder-access");
    const folders = await loadFolderAccessRows(workspaceId);
    const exceeds = createdGrants.some((grant) => {
      let current = folders.find((row) => row.id === parent.id);
      let allowed = current?.alwaysAccessible
        ? { canView: true, canClaim: true, canReview: true, canAdmin: true }
        : current
          ? localGrantForRole(current, grant.roleId)
          : { canView: true, canClaim: true, canReview: true, canAdmin: true };
      const seen = new Set<string>();
      while (current?.parentId && !seen.has(current.id)) {
        seen.add(current.id);
        const ancestor = folders.find((row) => row.id === current?.parentId);
        if (!ancestor) break;
        if (!ancestor.alwaysAccessible) {
          allowed = minGrantFlags(
            allowed,
            localGrantForRole(ancestor, grant.roleId),
          );
        }
        current = ancestor;
      }
      return (
        (grant.canView && !allowed.canView) ||
        (grant.canClaim && !allowed.canClaim) ||
        (grant.canReview && !allowed.canReview) ||
        (grant.canAdmin && !allowed.canAdmin)
      );
    });
    if (exceeds) {
      if (!canSetAccess) {
        return {
          ok: false,
          error: "Folder admins can’t grant access beyond the parent folder.",
        };
      }
      const { folderGrantConfirmKey, folderGrantConfirmMatches } = await import(
        "@/lib/folder-grant-confirm"
      );
      const affected = await prisma.membership.findMany({
        where: {
          workspaceId,
          role: { in: ["EDITOR", "MEMBER"] },
          user: { deletedAt: null },
          customRoles: {
            some: { roleId: { in: createdGrants.map((grant) => grant.roleId) } },
          },
        },
        select: { user: { select: { username: true } } },
      });
      const losers = affected
        .map((row) => row.user.username)
        .sort((a, b) => a.localeCompare(b));
      confirmLosers = losers;
      const store = await cookies();
      const secret =
        store.get("rowgon_session")?.value ??
        store.get("tidework_session")?.value ??
        process.env.SESSION_SECRET ??
        process.env.AUTH_SECRET ??
        "";
      if (!secret) {
        return {
          ok: false,
          error: "Could not confirm this folder change. Sign in again.",
        };
      }
      confirmRequired = true;
      const confirmInput = {
        workspaceId,
        actorId: user.id,
        folderId: parent.id,
        grants: createdGrants,
        allOpen: false,
        alwaysAccessible,
        alwaysVisible: false,
        hideFromUnauthorized,
        losers,
        folderUpdatedAt: parent.updatedAt.getTime(),
      };
      const confirmKey = folderGrantConfirmKey(confirmInput, secret);
      if (
        !folderGrantConfirmMatches(
          String(formData.get("confirmRestrict") ?? ""),
          confirmInput,
          secret,
        )
      ) {
        const roleRows = await prisma.workspaceRole.findMany({
          where: { workspaceId, id: { in: createdGrants.map((grant) => grant.roleId) } },
          select: { name: true },
        });
        return {
          ok: false,
          needsConfirm: true,
          confirmKey,
          error: `This grants access beyond the parent folder for ${roleRows.map((row) => row.name).join(", ")}.${
            losers.length > 0 ? ` Affected members: ${losers.join(", ")}.` : ""
          }`,
        };
      }
    }
  }

  const confirmToken = String(formData.get("confirmRestrict") ?? "").trim();
  try {
  await prisma.$transaction(async (tx) => {
    if (parentId) {
      await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${parentId} FOR UPDATE`;
      const lockedParent = await tx.folder.findFirst({
        where: { id: parentId, workspaceId },
      });
      if (!lockedParent) throw new Error("Parent folder not found.");
      if (confirmRequired) {
        if (!confirmToken) {
          throw new Error("Could not confirm this folder change. Sign in again.");
        }
        const { consumeFolderGrantConfirm } = await import(
          "@/lib/folder-grant-confirm"
        );
        const consumed = await consumeFolderGrantConfirm(confirmToken, tx);
        if (!consumed) throw new Error("Could not confirm this folder change. Sign in again.");
        const liveLosers = (
          await tx.membership.findMany({
            where: {
              workspaceId,
              role: { in: ["EDITOR", "MEMBER"] },
              user: { deletedAt: null },
              customRoles: {
                some: { roleId: { in: createdGrants.map((grant) => grant.roleId) } },
              },
            },
            select: { user: { select: { username: true } } },
          })
        )
          .map((row) => row.user.username)
          .sort((a, b) => a.localeCompare(b));
        if (liveLosers.join("\0") !== confirmLosers.join("\0")) {
          throw new Error("Could not confirm this folder change. Sign in again.");
        }
      }
      await tx.folder.update({
        where: { id: parentId },
        data: { updatedAt: new Date() },
      });
    }
    await tx.folder.create({
      data: {
        workspaceId,
        parentId,
        name,
        hideFromUnauthorized,
        alwaysVisible,
        alwaysAccessible,
        ...(createdGrants.length > 0
          ? {
              requiredRoles: {
                create: createdGrants,
              },
            }
          : {}),
      },
    });
  });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not create that folder.";
    return { ok: false, error: message };
  }

  touched(workspaceId);
  return { ok: true };
}

export async function renameFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Folder needs a name." };

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder) return { ok: false, error: "Folder not found." };
  const hidden = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (hidden) return { ok: false, error: "Folder not found." };
  if (isArchived(folder)) {
    return { ok: false, error: "That folder is archived. Restore it first." };
  }

  const denied = await requireFolderAdmin(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (denied) return denied;

  await prisma.folder.update({
    where: { id: folderId },
    data: { name },
  });

  touched(workspaceId);
  return { ok: true };
}

/** Nest a folder under another folder (or workspace root). */
export async function moveFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");
  const parentRaw = String(formData.get("parentId") ?? "").trim();
  const newParentId = parentRaw || null;

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to move folders.",
    };
  }

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder) return { ok: false, error: "Folder not found." };
  const hidden = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (hidden) return { ok: false, error: "Folder not found." };
  if (isArchived(folder)) {
    return { ok: false, error: "That folder is archived. Restore it first." };
  }

  const sourceDenied = await requireFolderAdmin(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (sourceDenied) return sourceDenied;

  if (newParentId === folderId) {
    return { ok: false, error: "A folder can’t nest inside itself." };
  }

  if (newParentId) {
    const parent = await prisma.folder.findFirst({
      where: { id: newParentId, workspaceId },
    });
    if (!parent) return { ok: false, error: "Destination folder not found." };
    const destHidden = await requireTaskFolderAccess(
      workspaceId,
      membership.id,
      newParentId,
      membership.role,
    );
    if (destHidden) return { ok: false, error: "Destination folder not found." };
    if (isArchived(parent)) {
      return {
        ok: false,
        error: "That destination is archived. Restore it first.",
      };
    }
    const destDenied = await requireFolderAdmin(
      workspaceId,
      membership.id,
      newParentId,
      membership.role,
    );
    if (destDenied) return destDenied;

    const descendants = await collectFolderDescendantIds(workspaceId, folderId);
    if (descendants.includes(newParentId)) {
      return {
        ok: false,
        error: "Can’t move a folder into one of its subfolders.",
      };
    }
  }

  if (folder.parentId === newParentId) {
    return { ok: true };
  }

  const workspaceAdmin = canManagePeople(membership.role);
  if (!workspaceAdmin && !newParentId) {
    const restricted =
      folder.hideFromUnauthorized ||
      folder.alwaysAccessible ||
      (await prisma.folderRole.count({ where: { folderId } })) > 0;
    if (restricted) {
      return {
        ok: false,
        error: "Only workspace admins can move a restricted folder to the workspace root.",
      };
    }
    if (folder.parentId) {
      const parent = await prisma.folder.findFirst({
        where: { id: folder.parentId, workspaceId },
        include: { requiredRoles: true },
      });
      if (
        parent &&
        (parent.alwaysAccessible ||
          parent.hideFromUnauthorized ||
          parent.requiredRoles.length > 0)
      ) {
        return {
          ok: false,
          error: "Only workspace admins can move a restricted folder to the workspace root.",
        };
      }
    }
  }

  const { loadFolderAccessRows } = await import("@/lib/folder-access");
  const tree = await loadFolderAccessRows(workspaceId);
  const moving = tree.find((row) => row.id === folderId);
  if (!moving) return { ok: false, error: "Folder not found." };
  const descendantIds = await collectFolderDescendantIds(workspaceId, folderId);
  if (!workspaceAdmin && !newParentId) {
    let current = moving.parentId
      ? tree.find((row) => row.id === moving.parentId)
      : undefined;
    const seen = new Set<string>();
    while (current) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      if (
        !current.alwaysAccessible &&
        (!folderIsOpen(current) || current.hideFromUnauthorized)
      ) {
        return {
          ok: false,
          error:
            "Only workspace admins can move a folder out from under a restricted ancestor.",
        };
      }
      current = current.parentId
        ? tree.find((row) => row.id === current?.parentId)
        : undefined;
    }
    for (const descendantId of descendantIds) {
      const descendant = tree.find((row) => row.id === descendantId);
      if (
        descendant &&
        !descendant.alwaysAccessible &&
        (!folderIsOpen(descendant) || descendant.hideFromUnauthorized)
      ) {
        return {
          ok: false,
          error:
            "Only workspace admins can move a folder tree that still has restricted descendants.",
        };
      }
    }
  }
  if (newParentId) {
    const dest = tree.find((row) => row.id === newParentId);
    if (!dest) return { ok: false, error: "Destination folder not found." };
  }

  try {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${folderId} FOR UPDATE`;
    if (newParentId) {
      await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${newParentId} FOR UPDATE`;
    }
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    const locked = await tx.folder.findFirst({
      where: { id: folderId, workspaceId },
    });
    if (!locked) throw new Error("Folder not found.");
    const actor = await tx.membership.findUnique({
      where: { id: membership.id },
      select: { role: true, userId: true },
    });
    if (!actor || actor.userId !== user.id) throw new Error("Folder not found.");
    const lockedAdmin = canManagePeople(actor.role);
    if (!lockedAdmin && !newParentId) {
      const grantCount = await tx.folderRole.count({ where: { folderId } });
      const restricted =
        locked.hideFromUnauthorized || locked.alwaysAccessible || grantCount > 0;
      if (restricted) {
        throw new Error(
          "Only workspace admins can move a restricted folder to the workspace root.",
        );
      }
    }
    if (newParentId) {
      const dest = await tx.folder.findFirst({
        where: { id: newParentId, workspaceId },
      });
      if (!dest) throw new Error("Destination folder not found.");
    }
    if (!lockedAdmin && !newParentId) {
      const { loadFolderAccessRows } = await import("@/lib/folder-access");
      const liveTree = await loadFolderAccessRows(workspaceId, tx);
      let current = locked.parentId
        ? liveTree.find((row) => row.id === locked.parentId)
        : undefined;
      const seen = new Set<string>();
      while (current) {
        if (seen.has(current.id)) break;
        seen.add(current.id);
        if (
          !current.alwaysAccessible &&
          (!folderIsOpen(current) || current.hideFromUnauthorized)
        ) {
          throw new Error(
            "Only workspace admins can move a folder out from under a restricted ancestor.",
          );
        }
        current = current.parentId
          ? liveTree.find((row) => row.id === current?.parentId)
          : undefined;
      }
    }
    await tx.folder.update({
      where: { id: folderId },
      data: { parentId: newParentId, updatedAt: new Date() },
    });
    if (descendantIds.length > 0) {
      await tx.folder.updateMany({
        where: { id: { in: descendantIds } },
        data: { updatedAt: new Date() },
      });
    }
    const { clampFolderTreeToParent } = await import("@/lib/folder-access");
    await clampFolderTreeToParent(workspaceId, folderId, tx);
  });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not move that folder.";
    return { ok: false, error: message };
  }

  touched(workspaceId);
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Move a task into a different folder in the same workspace. */
export async function moveTaskToFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const folderId = String(formData.get("folderId") ?? "").trim();

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  if (!folderId) return { ok: false, error: "Pick a destination folder." };

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to move tasks.",
    };
  }

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const folderUpdatedAt = task.folder.updatedAt;

  const sourceDenied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (sourceDenied) return sourceDenied;
  const lockedMove = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (lockedMove) return lockedMove;
  const claimedMove = await claimedPeerMoveDenied({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedMove) return { ok: false, error: claimedMove };

  const dest = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  const unseen = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (!dest || unseen) return { ok: false, error: "Destination folder not found." };
  if (isArchived(dest)) {
    return {
      ok: false,
      error: "That folder is archived. Restore it first.",
    };
  }

  const destAccess = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (
    !destAccess.byId.has(folderId) ||
    !canAccessFolder(folderId, destAccess.byId, destAccess.userRoleIds, {
      membershipRole: destAccess.membershipRole,
    })
  ) {
    return { ok: false, error: "Folder not found." };
  }
  if (
    !canFolderPermission(
      folderId,
      destAccess.byId,
      destAccess.userRoleIds,
      "claim",
      { membershipRole: destAccess.membershipRole },
    )
  ) {
    return { ok: false, error: "You can’t claim tasks in this folder." };
  }

  if (task.folderId === folderId) {
    return { ok: true };
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const destUpdatedAt = dest.updatedAt;
  const moved = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${task.id} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${task.folderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${folderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "FolderRole" WHERE "folderId" = ${task.folderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "FolderRole" WHERE "folderId" = ${folderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    const destFresh = await tx.folder.findFirst({
      where: { id: folderId, workspaceId, updatedAt: destUpdatedAt },
    });
    if (!destFresh || isArchived(destFresh)) return 0;
    const actorNow = await tx.membership.findUnique({
      where: { id: membership.id },
      select: { role: true, userId: true, updatedAt: true },
    });
    if (!actorNow || actorNow.userId !== user.id) return 0;
    const destAccessNow = await loadMembershipFolderAccess({
      workspaceId,
      membershipId: membership.id,
      membershipRole: actorNow.role,
      db: tx,
    });
    if (
      !destAccessNow.byId.has(folderId) ||
      !canAccessFolder(folderId, destAccessNow.byId, destAccessNow.userRoleIds, {
        membershipRole: destAccessNow.membershipRole,
      }) ||
      !canFolderPermission(
        folderId,
        destAccessNow.byId,
        destAccessNow.userRoleIds,
        "claim",
        { membershipRole: destAccessNow.membershipRole },
      )
    ) {
      return 0;
    }
    const updated = await tx.task.updateMany({
      where: await taskWriteGuard(task, folderUpdatedAt, membership),
      data: { folderId },
    });
    return updated.count;
  });
  if (moved !== 1) {
    return { ok: false, error: "This task changed. Reload and try again." };
  }

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "moved",
    message: `${personLabel(user)} moved this task to “${dest.name}”`,
  });

  touched(workspaceId);
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function deleteFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder) return { ok: false, error: "Folder not found." };
  const hidden = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (hidden) return { ok: false, error: "Folder not found." };

  const denied = await requireFolderAdmin(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (denied) return denied;

  const parentId = folder.parentId;
  await prisma.folder.delete({ where: { id: folderId } });

  touched(workspaceId);
  return {
    ok: true,
    resetUrl: parentId
      ? `/app/w/${workspaceId}?folder=${parentId}`
      : `/app/w/${workspaceId}`,
  };
}

export async function createTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to add tasks.",
    };
  }

  const typedName = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const priorityRaw = String(formData.get("priority") ?? "").trim();
  const priority = (priorityRaw || "MEDIUM") as TaskPriority;
  const dueRaw = String(formData.get("dueDate") ?? "").trim();
  const timeZone = await resolveUserTimeZone(user.timeZone);
  const quickAdd = dueRaw
    ? { name: typedName, dueKey: null }
    : parseQuickAddDate(typedName, zonedDayKey(new Date(), timeZone));
  const name = quickAdd.name;
  const resolvedDueRaw = dueRaw || quickAdd.dueKey || "";
  const assignTo = String(formData.get("assignTo") ?? "").trim();
  const tagNames = parseTagNames(String(formData.get("tags") ?? ""));

  if (!name) return { ok: false, error: "Task needs a name." };
  if (!isTaskPriority(priority)) {
    return { ok: false, error: "Pick a valid priority." };
  }

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  const unseen = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (!folder || unseen) return { ok: false, error: "Folder not found." };
  if (isArchived(folder)) {
    return { ok: false, error: "That folder is archived. Restore it to add tasks." };
  }

  const deniedCreate = await requireTaskCreateAccess(
    workspaceId,
    membership.id,
    folderId,
    membership.role,
  );
  if (deniedCreate) return deniedCreate;

  if (tagNames.length > 0 && !canCreatePublicTags(membership.role)) {
    return { ok: false, error: "Only editors and above can add public tags." };
  }

  let assignedUserId: string | null = null;
  let assignedUsername: string | null = null;
  if (assignTo) {
    const targetMembership = await prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: assignTo } },
      include: { user: true },
    });
    if (!targetMembership) {
      return { ok: false, error: "Assignee must be a workspace member." };
    }
    assignedUserId = targetMembership.userId;
    assignedUsername = personLabel(targetMembership.user);
  }

  const cadenceRaw = String(formData.get("recurrenceCadence") ?? "").trim();
  const cadence =
    cadenceRaw === "daily" || cadenceRaw === "weekly" || cadenceRaw === "monthly"
      ? cadenceRaw
      : null;
  const weekDays = String(formData.get("recurrenceWeekDays") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(",");
  const monthDays = String(formData.get("recurrenceMonthDays") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(",");
  const spawnModeRaw = String(
    formData.get("recurrenceSpawnMode") ?? "complete",
  ).trim();
  const spawnMode =
    spawnModeRaw === "due" || spawnModeRaw === "both" || spawnModeRaw === "complete"
      ? spawnModeRaw
      : "complete";
  const nextAssigneeRaw = String(
    formData.get("recurrenceNextAssignee") ?? "pool",
  ).trim();
  const nextAssignee =
    nextAssigneeRaw === "same" ||
    nextAssigneeRaw === "clear" ||
    nextAssigneeRaw === "pool"
      ? nextAssigneeRaw
      : "pool";

  if (cadence === "weekly" && !weekDays) {
    return { ok: false, error: "Pick at least one weekday for weekly recurrence." };
  }
  if (cadence === "monthly" && !monthDays) {
    return {
      ok: false,
      error: "Pick at least one month day for monthly recurrence.",
    };
  }
  if (cadence && !resolvedDueRaw) {
    return { ok: false, error: "Recurring tasks need a first due date." };
  }
  const dueDate = resolvedDueRaw ? parseDateOnly(resolvedDueRaw) : null;
  if (resolvedDueRaw && !dueDate) {
    return { ok: false, error: "Pick a valid due date." };
  }

  const { assertCanCreateTask } = await import("@/lib/storage-usage");
  const storageError = await assertCanCreateTask(
    workspaceId,
    Buffer.byteLength(name) + Buffer.byteLength(description),
  );
  if (storageError) return { ok: false, error: storageError };

  const task = await prisma.task.create({
    data: {
      workspaceId,
      folderId,
      name,
      description,
      priority,
      dueDate,
      createdById: user.id,
      assigneeId: assignedUserId,
      status: "OPEN",
      recurrenceCadence: cadence,
      recurrenceWeekDays:
        cadence === "weekly"
          ? weekDays
          : cadence === "daily"
            ? "0,1,2,3,4,5,6"
            : null,
      recurrenceMonthDays: cadence === "monthly" ? monthDays : null,
      recurrenceSpawnMode: cadence ? spawnMode : null,
      recurrenceNextAssignee: cadence ? nextAssignee : null,
    },
  });

  if (cadence) {
    await prisma.task.update({
      where: { id: task.id },
      data: { recurrenceSeriesId: task.id },
    });
  }

  for (const tagName of tagNames) {
    let tag = await prisma.tag.findFirst({
      where: { workspaceId, name: tagName, isPublic: true },
    });
    if (!tag) {
      tag = await prisma.tag.create({
        data: {
          workspaceId,
          name: tagName,
          isPublic: true,
          creatorId: user.id,
        },
      });
    }
    await prisma.taskTag.upsert({
      where: { taskId_tagId: { taskId: task.id, tagId: tag.id } },
      create: { taskId: task.id, tagId: tag.id },
      update: {},
    });
  }

  await recordTaskActivity({
    taskId: task.id,
    actorId: user.id,
    type: "created",
    message: assignedUsername
      ? `${personLabel(user)} created this task · Assigned to ${assignedUsername}`
      : `${personLabel(user)} created this task`,
  });

  if (assignedUserId && assignedUsername) {
    const assignBody = `${personLabel(user)} assigned you “${name}”.`;
    await prisma.notification.create({
      data: {
        userId: assignedUserId,
        type: "TASK_ASSIGNED",
        title: "Task assigned to you",
        body: assignBody,
        meta: JSON.stringify({ workspaceId, taskId: task.id, folderId }),
      },
    });
    await Promise.all([
      pushAlertInboxForUsers([assignedUserId], {
        title: "Task assigned to you",
        body: assignBody,
        url: `/app/w/${workspaceId}?folder=${folderId}`,
        tag: `task-${task.id}`,
      }),
      pushRefreshForUsers([assignedUserId, user.id], [`/app/w/${workspaceId}`]),
    ]);
  }

  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Editor+ assigns (or clears) an open task directly, without the claim dance. */
export async function assignTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const assignTo = String(formData.get("assignTo") ?? "").trim();

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };

  const denied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  if (task.status !== "OPEN") {
    return { ok: false, error: "Only open tasks can be auto-assigned." };
  }
  const claimedPeer = await requireClaimedPeerMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedPeer) return claimedPeer;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  if (!assignTo) {
    const wrote = await writeTaskIfUnchanged(
      task,
      { assigneeId: null, ...CLEARED_COMPLETION_STATE },
      task.folder.updatedAt,
      membership,
    );
    if (!wrote) return TASK_CHANGED;
    await recordTaskActivity({
      taskId,
      actorId: user.id,
      type: "assignment_cleared",
      message: `${personLabel(user)} cleared the assignment`,
    });
    touched(workspaceId);
    return { ok: true };
  }

  const targetMembership = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: assignTo } },
    include: { user: true },
  });
  if (!targetMembership) {
    return { ok: false, error: "Assignee must be a workspace member." };
  }
  const targetStamp = targetMembership.updatedAt;
  const targetAccess = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: targetMembership.id,
    membershipRole: targetMembership.role,
  });
  if (
    !canFolderPermission(
      task.folderId,
      targetAccess.byId,
      targetAccess.userRoleIds,
      "claim",
      { membershipRole: targetAccess.membershipRole },
    )
  ) {
    return { ok: false, error: "That member can’t claim tasks in this folder." };
  }

  const targetStill = await prisma.membership.findUnique({
    where: { id: targetMembership.id },
    select: { updatedAt: true, role: true },
  });
  if (
    !targetStill ||
    targetStill.updatedAt.getTime() !== targetStamp.getTime()
  ) {
    return TASK_CHANGED;
  }
  const assigned = await mutateIfTaskUnchanged(
    task,
    task.folder.updatedAt,
    async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${targetMembership.id} FOR UPDATE`;
      const targetNow = await tx.membership.findUnique({
        where: { id: targetMembership.id },
        select: { updatedAt: true, role: true, userId: true, workspaceId: true },
      });
      if (
        !targetNow ||
        targetNow.userId !== targetMembership.userId ||
        targetNow.workspaceId !== workspaceId ||
        targetNow.updatedAt.getTime() !== targetStamp.getTime()
      ) {
        throw new Error("TASK_CHANGED");
      }
      const { loadMembershipFolderAccess } = await import("@/lib/folder-access");
      const targetAccessNow = await loadMembershipFolderAccess({
        workspaceId,
        membershipId: targetMembership.id,
        membershipRole: targetNow.role,
        db: tx,
      });
      if (
        !canFolderPermission(
          task.folderId,
          targetAccessNow.byId,
          targetAccessNow.userRoleIds,
          "claim",
          { membershipRole: targetNow.role },
        )
      ) {
        throw new Error("TASK_CHANGED");
      }
      const wrote = await tx.task.updateMany({
        where: await taskWriteGuard(task, task.folder.updatedAt, membership),
        data: {
          assigneeId: targetMembership.userId,
          status: "OPEN",
          ...CLEARED_COMPLETION_STATE,
        },
      });
      if (wrote.count !== 1) throw new Error("TASK_CHANGED");
    },
    membership,
  ).catch(() => false);
  if (!assigned) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "assigned",
    message: `${personLabel(user)} assigned this to ${personLabel(targetMembership.user)}`,
  });

  const assignBody = `${personLabel(user)} assigned you “${task.name}”.`;
  await prisma.notification.create({
    data: {
      userId: targetMembership.userId,
      type: "TASK_ASSIGNED",
      title: "Task assigned to you",
      body: assignBody,
      meta: JSON.stringify({
        workspaceId,
        taskId,
        folderId: task.folderId,
      }),
    },
  });

  await Promise.all([
    pushAlertInboxForUsers([targetMembership.userId], {
      title: "Task assigned to you",
      body: assignBody,
      url: `/app/w/${workspaceId}?folder=${task.folderId}`,
      tag: `task-${taskId}`,
    }),
    pushRefreshForUsers(
      [targetMembership.userId, user.id],
      [`/app/w/${workspaceId}`],
    ),
  ]);

  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function claimTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };

  const denied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
    "claim",
  );
  if (denied && !denied.ok) {
    // A folder the caller cannot see must look like a missing task.
    return denied.error === "Folder not found."
      ? { ok: false, error: "Task not found." }
      : denied;
  }

  if (task.assigneeId && task.assigneeId !== user.id) {
    return {
      ok: false,
      error: "This task is assigned to someone else — you can’t claim it.",
    };
  }
  if (task.status !== "OPEN" && !(task.status === "CLAIMED" && !task.assigneeId)) {
    return { ok: false, error: "This task isn’t open to claim." };
  }
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  const claimed = await writeTaskIfUnchanged(
    task,
    {
      assigneeId: user.id,
      status: "CLAIMED",
      claimedAt: new Date(),
      lastUnclaimReason: null,
      lastUnclaimWorkNote: null,
      lastUnclaimedById: null,
      ...CLEARED_COMPLETION_STATE,
    },
    task.folder.updatedAt,
    membership,
  );
  if (!claimed) return TASK_CHANGED;

  // Restore this user's remembered private tags for this task.
  const remembered = await prisma.rememberedPrivateTag.findMany({
    where: { userId: user.id, taskId },
  });
  if (remembered.length > 0) {
    await prisma.taskTag.createMany({
      data: remembered.map((r) => ({ taskId: r.taskId, tagId: r.tagId })),
      skipDuplicates: true,
    });
    await prisma.rememberedPrivateTag.deleteMany({
      where: { userId: user.id, taskId },
    });
  }

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "claimed",
    message: `${personLabel(user)} claimed this task`,
  });

  touched(workspaceId);
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function unclaimTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const workNote = String(formData.get("workNote") ?? "").trim();
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  if (!reason) {
    return { ok: false, error: "Say why you’re unclaiming this task." };
  }

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: {
      tags: { include: { tag: true } },
      folder: { select: { updatedAt: true } },
    },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const denied = await requireAssigneeWriteAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  if (task.assigneeId !== user.id) {
    return { ok: false, error: "Only the assignee can unclaim this task." };
  }
  if (task.status === "IN_REVIEW" || task.status === "DONE") {
    return {
      ok: false,
      error: "Finish or wait for review before unclaiming.",
    };
  }
  if (task.status !== "CLAIMED" && task.status !== "OPEN") {
    return { ok: false, error: "Only claimed tasks can be unclaimed." };
  }

  const privateLinks = task.tags.filter(
    (tt) => !tt.tag.isPublic && tt.tag.creatorId === user.id,
  );

  if (privateLinks.length > 0) {
    await prisma.rememberedPrivateTag.createMany({
      data: privateLinks.map((tt) => ({
        userId: user.id,
        taskId,
        tagId: tt.tagId,
      })),
      skipDuplicates: true,
    });
    await prisma.taskTag.deleteMany({
      where: {
        taskId,
        tagId: { in: privateLinks.map((tt) => tt.tagId) },
      },
    });
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const unclaimed = await writeTaskIfUnchanged(
    task,
    {
      assigneeId: null,
      status: "OPEN",
      claimedAt: null,
      lastUnclaimReason: reason,
      lastUnclaimWorkNote: workNote || null,
      lastUnclaimedById: user.id,
      ...CLEARED_COMPLETION_STATE,
    },
    task.folder.updatedAt,
    membership,
  );
  if (!unclaimed) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "unclaimed",
    message: workNote
      ? `${personLabel(user)} unclaimed this task: ${reason} — ${workNote}`
      : `${personLabel(user)} unclaimed this task: ${reason}`,
  });

  touched(workspaceId);
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function updateTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const name = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const priority = String(formData.get("priority") ?? "MEDIUM") as TaskPriority;
  const dueRaw = String(formData.get("dueDate") ?? "").trim();

  if (!name) return { ok: false, error: "Task needs a name." };
  if (!isTaskPriority(priority)) {
    return { ok: false, error: "Pick a valid priority." };
  }
  const dueDate = dueRaw ? parseDateOnly(dueRaw) : null;
  if (dueRaw && !dueDate) {
    return { ok: false, error: "Pick a valid due date." };
  }

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const folderUpdatedAt = task.folder.updatedAt;
  const denied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return locked;
  const claimedPeer = await requireClaimedPeerMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedPeer) return claimedPeer;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  const wrote = await writeTaskIfUnchanged(
    task,
    {
      name,
      description,
      priority,
      dueDate,
    },
    folderUpdatedAt,
    membership,
  );
  if (!wrote) {
    return { ok: false, error: "This task changed. Reload and try again." };
  }

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "updated",
    message: `${personLabel(user)} updated this task`,
  });

  touched(workspaceId);
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function deleteTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };

  const denied = await requireTaskDeleteAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const deleted = await writeTaskIfUnchanged(
    task,
    { deletedAt: new Date(), deletedById: user.id },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!deleted) return TASK_CHANGED;

  touched(workspaceId);
  revalidatePath("/app/calendar");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Put back a task deleted from the task menu, while undo is still offered. */
export async function undoDeleteTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: { not: null } },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task?.deletedAt) return { ok: false, error: "Task not found." };

  const viewDenied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
  );
  if (viewDenied) return { ok: false, error: "Task not found." };
  if (Date.now() - task.deletedAt.getTime() > TASK_UNDO_WINDOW_MS) {
    return { ok: false, error: "Undo is no longer available." };
  }
  const adminDenied = await requireFolderAdmin(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
  );
  if (
    !canUndoDeleteTask({
      canFolderAdmin: !adminDenied,
      deletedById: task.deletedById,
      userId: user.id,
    })
  ) {
    return { ok: false, error: "You can’t restore this task." };
  }
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const restored = await prisma.task.updateMany({
    where: {
      id: taskId,
      workspaceId,
      deletedAt: task.deletedAt,
      status: task.status,
      assigneeId: task.assigneeId,
      folderId: task.folderId,
      folder: { updatedAt: task.folder.updatedAt },
      workspace: {
        memberships: {
          some: {
            id: membership.id,
            role: membership.role,
            updatedAt: membership.updatedAt,
          },
        },
      },
    },
    data: { deletedAt: null, deletedById: null },
  });
  if (restored.count !== 1) return TASK_CHANGED;

  touched(workspaceId);
  revalidatePath("/app/calendar");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Claim, creator, or workspace admin removes the current assignee and returns the task to OPEN. */
export async function forceUnclaimTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const workNote = String(formData.get("workNote") ?? "").trim();

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  if (!reason) {
    return { ok: false, error: "Say why you’re force-unclaiming this task." };
  }

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: {
      tags: { include: { tag: true } },
      assignee: true,
      folder: { select: { updatedAt: true } },
    },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const viewDenied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
  );
  if (viewDenied) return { ok: false, error: "Task not found." };
  if (!task.assigneeId) {
    return { ok: false, error: "This task isn’t claimed." };
  }
  if (task.status === "DONE") {
    return { ok: false, error: "Done tasks can’t be force-unclaimed." };
  }
  if (await folderTreeAlwaysAccessible(task.folderId)) {
    // Holding the claim is not a grant: view-only folders need a real one.
    const writeDenied = await requireAssigneeWriteAccess({
      workspaceId,
      membershipId: membership.id,
      membershipRole: membership.role,
      folderId: task.folderId,
      userId: user.id,
      createdById: task.createdById,
    });
    const review = await assertFolderPermission({
      workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
      permission: "review",
    });
    if (writeDenied && !review.ok) return writeDenied;
  }
  const reviewAccess = await assertFolderPermission({
    workspaceId,
    folderId: task.folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
    permission: "review",
  });
  const isClaimer = task.assigneeId === user.id;
  const isReviewer = reviewAccess.ok;
  const isAdmin = canManagePeople(membership.role);
  if (!isClaimer && !isReviewer && !isAdmin) {
    return { ok: false, error: "You can’t force-unclaim this task." };
  }
  if (task.status === "IN_REVIEW" && !isClaimer && !isReviewer && !isAdmin) {
    return { ok: false, error: "You can’t force-unclaim a task in review." };
  }

  const assigneeId = task.assigneeId;
  const privateLinks = task.tags.filter(
    (tt) => !tt.tag.isPublic && tt.tag.creatorId === assigneeId,
  );

  if (privateLinks.length > 0) {
    await prisma.rememberedPrivateTag.createMany({
      data: privateLinks.map((tt) => ({
        userId: assigneeId,
        taskId,
        tagId: tt.tagId,
      })),
      skipDuplicates: true,
    });
    await prisma.taskTag.deleteMany({
      where: {
        taskId,
        tagId: { in: privateLinks.map((tt) => tt.tagId) },
      },
    });
  }

  const assigneeLabel = task.assignee ? personLabel(task.assignee) : "assignee";
  const note = workNote
    ? workNote
    : `Force-unclaimed from ${assigneeLabel} by ${personLabel(user)}.`;

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const forced = await writeTaskIfUnchanged(
    task,
    {
      assigneeId: null,
      status: "OPEN",
      claimedAt: null,
      completionComment: null,
      lastUnclaimReason: reason,
      lastUnclaimWorkNote: note,
      lastUnclaimedById: user.id,
      ...CLEARED_COMPLETION_STATE,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!forced) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "force_unclaimed",
    message: `${personLabel(user)} force-unclaimed from ${assigneeLabel}: ${reason}`,
  });

  const unclaimBody = `“${task.name}” was force-unclaimed: ${reason}`;
  await prisma.notification.create({
    data: {
      userId: assigneeId,
      type: "TASK_REOPENED",
      title: "Task unclaimed by editor",
      body: unclaimBody,
      meta: JSON.stringify({
        workspaceId,
        taskId,
        folderId: task.folderId,
      }),
    },
  });

  await Promise.all([
    pushAlertInboxForUsers([assigneeId], {
      title: "Task unclaimed by editor",
      body: unclaimBody,
      url: `/app/w/${workspaceId}?folder=${task.folderId}`,
      tag: `task-${taskId}`,
    }),
    pushRefreshForUsers([assigneeId, user.id], [`/app/w/${workspaceId}`]),
  ]);
  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Finish a claimed task in one step when the claimer is also allowed to review. */
export async function completeOwnTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const denied = await requireAssigneeWriteAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  if (task.assigneeId !== user.id) {
    return { ok: false, error: "Only the person who claimed this task can complete it." };
  }
  if (task.status !== "CLAIMED" && task.status !== "OPEN") {
    return { ok: false, error: "This task isn’t ready to complete." };
  }

  const [memberCount, reviewAccess] = await Promise.all([
    prisma.membership.count({ where: { workspaceId } }),
    assertFolderPermission({
      workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
      permission: "review",
    }),
  ]);
  if (
    !canCompleteOwnTask({
      role: membership.role,
      mustSendApproval: membership.mustSendApproval,
      memberCount,
      canReviewFolder: reviewAccess.ok,
      assigneeId: task.assigneeId,
      userId: user.id,
      status: task.status,
    })
  ) {
    return { ok: false, error: "Send this task for review instead." };
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const completedOwn = await writeTaskIfUnchanged(
    task,
    {
      status: "DONE",
      completedAt: new Date(),
      completedFromStatus: task.status,
      completedById: user.id,
      lastSendBackReason: null,
      lastSentBackById: null,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!completedOwn) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "approved",
    message: `${personLabel(user)} completed this task`,
  });
  const spawnedOwn = await spawnNextRecurringTask(taskId, "complete");
  if (spawnedOwn?.id) {
    await prisma.task.updateMany({
      where: { id: taskId, status: "DONE", completedSpawnedTaskId: null },
      data: { completedSpawnedTaskId: spawnedOwn.id },
    });
  }
  touched(workspaceId);
  revalidatePath("/app/calendar");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Put a just-completed task back, including a review approval, for a short window. */
export async function undoCompleteTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };

  const denied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
  );
  if (denied) return { ok: false, error: "Task not found." };
  if (task.status !== "DONE" || !task.completedAt) {
    return { ok: false, error: "That task is no longer completed." };
  }
  if (Date.now() - task.completedAt.getTime() > TASK_UNDO_WINDOW_MS) {
    return { ok: false, error: "Undo is no longer available." };
  }

  const [reviewAccess, claimAccess] = await Promise.all([
    assertFolderPermission({
      workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
      permission: "review",
    }),
    assertFolderPermission({
      workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
      permission: "claim",
    }),
  ]);
  if (
    !canUndoCompleteTask({
      role: membership.role,
      canReviewGrant: reviewAccess.ok,
      completedById: task.completedById,
      userId: user.id,
      completedFromStatus: task.completedFromStatus,
    })
  ) {
    return { ok: false, error: "Only a reviewer can undo this completion." };
  }
  if (
    task.completedById === user.id &&
    !canManagePeople(membership.role) &&
    !claimAccess.ok &&
    !reviewAccess.ok
  ) {
    return { ok: false, error: "Only a reviewer can undo this completion." };
  }

  const restoredStatus = restoreCompletedStatus({
    completedFromStatus: task.completedFromStatus,
    assigneeId: task.assigneeId,
  });

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const undone = await writeTaskIfUnchanged(
    task,
    {
      status: restoredStatus,
      completedAt: null,
      completedFromStatus: null,
      completedById: null,
      completedSpawnedTaskId: null,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!undone) return TASK_CHANGED;

  const spawnResult = await retireUntouchedSpawn({
    workspaceId,
    spawnedTaskId: task.completedSpawnedTaskId,
  });

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "completion_undone",
    message:
      spawnResult === "kept"
        ? `${personLabel(user)} undid the completion. The next occurrence stayed because it was claimed or edited.`
        : `${personLabel(user)} undid the completion`,
  });
  touched(workspaceId);
  revalidatePath("/app/calendar");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Claim, creator, or workspace admin can put a completed task back in progress. */
export async function reopenCompletedTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };

  const viewDenied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
  );
  if (viewDenied) return { ok: false, error: "Task not found." };
  if (task.status !== "DONE") {
    return { ok: false, error: "That task isn’t completed." };
  }
  const reviewAccess = await assertFolderPermission({
    workspaceId,
    folderId: task.folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
    permission: "review",
  });
  if (!canManagePeople(membership.role) && !reviewAccess.ok) {
    return { ok: false, error: "Only a reviewer can reopen a completed task." };
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const reopened = await writeTaskIfUnchanged(
    task,
    {
      status: task.assigneeId ? "CLAIMED" : "OPEN",
      completionComment: null,
      ...CLEARED_COMPLETION_STATE,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!reopened) return TASK_CHANGED;

  await retireUntouchedSpawn({
    workspaceId,
    spawnedTaskId: task.completedSpawnedTaskId,
  });

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "reopened",
    message: `${personLabel(user)} reopened this task`,
  });
  touched(workspaceId);
  revalidatePath("/app/calendar");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function completeTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const comment = String(formData.get("comment") ?? "").trim();
  if (!comment) {
    return { ok: false, error: "Add a short note on what you completed." };
  }

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;
  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const deniedComplete = await requireAssigneeWriteAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (deniedComplete) return deniedComplete;
  if (task.assigneeId !== user.id) {
    return { ok: false, error: "Only the assignee can mark this ready for review." };
  }
  if (task.status !== "CLAIMED" && task.status !== "OPEN") {
    return { ok: false, error: "This task isn’t ready to submit." };
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const submitted = await writeTaskIfUnchanged(
    task,
    {
      status: "IN_REVIEW",
      completionComment: comment,
      lastSendBackReason: null,
      lastSentBackById: null,
      ...CLEARED_COMPLETION_STATE,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!submitted) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "submitted_review",
    message: `${personLabel(user)} submitted for review: ${comment}`,
  });

  const ownersAndAdmins = await prisma.membership.findMany({
    where: { workspaceId, role: { in: ["OWNER", "ADMIN"] } },
  });

  const reviewBody = `${personLabel(user)} finished “${task.name}”: ${comment}`;
  await prisma.notification.createMany({
    data: ownersAndAdmins.map((m) => ({
      userId: m.userId,
      type: "TASK_REVIEW",
      title: "Ready for review",
      body: reviewBody,
      meta: JSON.stringify({
        workspaceId,
        taskId,
        folderId: task.folderId,
      }),
    })),
  });

  const reviewUserIds = ownersAndAdmins.map((m) => m.userId);
  await Promise.all([
    pushAlertInboxForUsers(reviewUserIds, {
      title: "Ready for review",
      body: reviewBody,
      url: `/app/w/${workspaceId}?folder=${task.folderId}`,
      tag: `task-review-${taskId}`,
    }),
    pushRefreshForUsers(
      [...reviewUserIds, user.id],
      [`/app/w/${workspaceId}`],
    ),
  ]);
  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function reviewTaskAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const decision = String(formData.get("decision") ?? "") as "approve" | "reopen";
  const reason = String(formData.get("reason") ?? "").trim();
  const approveComment = String(formData.get("approveComment") ?? "").trim();

  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  if (decision !== "approve" && decision !== "reopen") {
    return { ok: false, error: "Pick approve or send back." };
  }
  if (decision === "reopen" && !reason) {
    return { ok: false, error: "Say why you’re sending this task back." };
  }

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const deniedReview = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    task.folderId,
    membership.role,
    "review",
  );
  if (deniedReview) return { ok: false, error: "Task not found." };
  if (task.status !== "IN_REVIEW") {
    return { ok: false, error: "Nothing to review." };
  }

  if (task.assigneeId && task.assigneeId === user.id) {
    const claimer = await prisma.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: task.assigneeId },
      },
      select: { mustSendApproval: true },
    });
    if (claimer?.mustSendApproval) {
      return {
        ok: false,
        error:
          decision === "approve"
            ? "You can’t approve your own task while approval is required."
            : "You can’t send back your own task while approval is required.",
      };
    }
  }

  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const reviewed = await writeTaskIfUnchanged(
    task,
    {
      status: decision === "approve" ? "DONE" : "CLAIMED",
      completionComment: decision === "approve" ? task.completionComment : null,
      completedAt: decision === "approve" ? new Date() : null,
      completedFromStatus: decision === "approve" ? task.status : null,
      completedById: decision === "approve" ? user.id : null,
      completedSpawnedTaskId: decision === "approve" ? task.completedSpawnedTaskId : null,
      lastSendBackReason: decision === "reopen" ? reason : null,
      lastSentBackById: decision === "reopen" ? user.id : null,
    },
    task.folder?.updatedAt ?? (await readFolderUpdatedAt(task.folderId)),
    membership,
  );
  if (!reviewed) return TASK_CHANGED;

  if (decision === "approve") {
    await recordTaskActivity({
      taskId,
      actorId: user.id,
      type: "approved",
      message: approveComment
        ? `${personLabel(user)} approved: ${approveComment}`
        : `${personLabel(user)} approved this task`,
    });
    const spawnedReview = await spawnNextRecurringTask(taskId, "complete");
    if (spawnedReview?.id) {
      await prisma.task.updateMany({
        where: { id: taskId, status: "DONE", completedSpawnedTaskId: null },
        data: { completedSpawnedTaskId: spawnedReview.id },
      });
    }
  } else {
    await retireUntouchedSpawn({
      workspaceId,
      spawnedTaskId: task.completedSpawnedTaskId,
    });
    await recordTaskActivity({
      taskId,
      actorId: user.id,
      type: "sent_back",
      message: `${personLabel(user)} sent back: ${reason}`,
    });
  }

  const reviewTitle =
    decision === "approve" ? "Task approved" : "Needs more work";
  const reviewDecisionBody =
    decision === "approve"
      ? approveComment
        ? `“${task.name}” was approved: ${approveComment}`
        : `“${task.name}” was approved.`
      : `“${task.name}” was sent back: ${reason}`;

  if (task.assigneeId) {
    await prisma.notification.create({
      data: {
        userId: task.assigneeId,
        type: decision === "approve" ? "TASK_APPROVED" : "TASK_REOPENED",
        title: reviewTitle,
        body: reviewDecisionBody,
        meta: JSON.stringify({
          workspaceId,
          taskId,
          folderId: task.folderId,
        }),
      },
    });
  }

  const notifyIds = [user.id, task.assigneeId].filter(Boolean) as string[];
  await Promise.all([
    task.assigneeId
      ? pushAlertInboxForUsers([task.assigneeId], {
          title: reviewTitle,
          body: reviewDecisionBody,
          url: `/app/w/${workspaceId}?folder=${task.folderId}`,
          tag: `task-${taskId}`,
        })
      : Promise.resolve(),
    pushRefreshForUsers(notifyIds, [`/app/w/${workspaceId}`]),
  ]);
  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function addChecklistItemAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const label = String(formData.get("label") ?? "").trim();
  if (!label) return { ok: false, error: "Checklist item needs a label." };

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const denied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return locked;
  const claimedPeer = await requireClaimedPeerMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedPeer) return claimedPeer;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const wrote = await mutateIfTaskUnchanged(
    task,
    task.folder.updatedAt,
    async (tx) => {
      const count = await tx.taskChecklistItem.count({ where: { taskId } });
      await tx.taskChecklistItem.create({
        data: { taskId, label, sortOrder: count },
      });
    },
    membership,
  );
  if (!wrote) return TASK_CHANGED;

  await recordTaskActivity({
    taskId,
    actorId: user.id,
    type: "checklist_added",
    message: `${personLabel(user)} added checklist item “${label}”`,
  });

  touched(workspaceId);
  return { ok: true };
}

export async function toggleChecklistItemAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  return toggleChecklistItemCore(formData);
}

async function toggleChecklistItemCore(formData: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const denied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return locked;
  const claimedPeer = await requireClaimedPeerMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedPeer) return claimedPeer;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;
  const item = await prisma.taskChecklistItem.findFirst({
    where: { id: itemId, taskId },
  });
  if (!item) return { ok: false, error: "Checklist item not found." };
  const wrote = await mutateIfTaskUnchanged(
    task,
    task.folder.updatedAt,
    async (tx) => {
      const toggled = await tx.taskChecklistItem.updateMany({
        where: { id: itemId, taskId, done: item.done },
        data: { done: !item.done },
      });
      if (toggled.count !== 1) throw new Error("TASK_CHANGED");
    },
    membership,
  );
  if (!wrote) return TASK_CHANGED;

  // Saved on the task. Checking an item does not notify reviewers.
  touched(workspaceId);
  return { ok: true };
}

export async function addPrivateTagAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const access = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (
    !access.byId.has(task.folderId) ||
    !canAccessFolder(task.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: false, error: "Task not found." };
  }
  if (task.assigneeId !== user.id) {
    return { ok: false, error: "Claim the task first to add your private tags." };
  }
  const assigneeDenied = await requireAssigneeWriteAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (assigneeDenied) return assigneeDenied;
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return locked;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  const names = parseTagNames(String(formData.get("name") ?? ""));
  if (names.length === 0) return { ok: false, error: "Tag needs a name." };

  const wrotePrivate = await mutateIfTaskUnchanged(
    task,
    task.folder.updatedAt,
    async (tx) => {
      for (const name of names) {
        let tag = await tx.tag.findFirst({
          where: {
            workspaceId,
            name,
            isPublic: false,
            creatorId: user.id,
          },
        });

        if (!tag) {
          tag = await tx.tag.create({
            data: {
              workspaceId,
              name,
              isPublic: false,
              creatorId: user.id,
            },
          });
        }

        await tx.taskTag.upsert({
          where: { taskId_tagId: { taskId, tagId: tag.id } },
          create: { taskId, tagId: tag.id },
          update: {},
        });
      }
    },
    membership,
  );
  if (!wrotePrivate) return TASK_CHANGED;

  touched(workspaceId);
  return { ok: true };
}

export async function addPublicTagAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const task = await prisma.task.findFirst({
    where: { id: taskId, workspaceId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const denied = await requireTaskEditAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
  });
  if (denied) return denied;
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return locked;
  const claimedPeer = await requireClaimedPeerMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedPeer) return claimedPeer;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  const names = parseTagNames(String(formData.get("name") ?? ""));
  if (names.length === 0) return { ok: false, error: "Tag needs a name." };

  const wrotePublic = await mutateIfTaskUnchanged(
    task,
    task.folder.updatedAt,
    async (tx) => {
      for (const name of names) {
        let tag = await tx.tag.findFirst({
          where: { workspaceId, name, isPublic: true },
        });
        if (!tag) {
          tag = await tx.tag.create({
            data: { workspaceId, name, isPublic: true, creatorId: user.id },
          });
        }

        await tx.taskTag.upsert({
          where: { taskId_tagId: { taskId, tagId: tag.id } },
          create: { taskId, tagId: tag.id },
          update: {},
        });
      }
    },
    membership,
  );
  if (!wrotePublic) return TASK_CHANGED;

  touched(workspaceId);
  return { ok: true };
}

export async function removeTaskTagAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const taskId = String(formData.get("taskId") ?? "");
  const tagId = String(formData.get("tagId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Task not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;

  const link = await prisma.taskTag.findUnique({
    where: { taskId_tagId: { taskId, tagId } },
    include: {
      tag: true,
      task: { include: { folder: { select: { updatedAt: true } } } },
    },
  });
  if (!link || link.task.workspaceId !== workspaceId) {
    return { ok: false, error: "Tag not found on this task." };
  }
  const viewDenied = await requireTaskFolderAccess(
    workspaceId,
    membership.id,
    link.task.folderId,
    membership.role,
  );
  if (viewDenied) return { ok: false, error: "Tag not found on this task." };
  if (link.tag.isPublic) {
    const editDenied = await requireTaskEditAccess({
      workspaceId,
      membershipId: membership.id,
      membershipRole: membership.role,
      folderId: link.task.folderId,
      userId: user.id,
      createdById: link.task.createdById,
    });
    if (editDenied) return editDenied;
    const claimedPeer = await requireClaimedPeerMutation({
      workspaceId,
      membershipId: membership.id,
      membershipRole: membership.role,
      folderId: link.task.folderId,
      userId: user.id,
      createdById: link.task.createdById,
      assigneeId: link.task.assigneeId,
      status: link.task.status,
    });
    if (claimedPeer) return claimedPeer;
  }
  const locked = await requireLockedTaskMutation({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: link.task.folderId,
    userId: user.id,
    createdById: link.task.createdById,
    status: link.task.status,
  });
  if (locked) return locked;
  if (!(await membershipStillCurrent(membership))) return TASK_CHANGED;

  if (link.tag.isPublic) {
    const claimDenied = await requireTaskFolderAccess(
      workspaceId,
      membership.id,
      link.task.folderId,
      membership.role,
      "claim",
    );
    if (claimDenied) {
      return { ok: false, error: "You can’t remove tags on this task." };
    }
  } else if (link.task.assigneeId !== user.id && link.tag.creatorId !== user.id) {
    return { ok: false, error: "You can only remove your own private tags." };
  } else if (await folderTreeAlwaysAccessible(link.task.folderId)) {
    const writeDenied = await requireAssigneeWriteAccess({
      workspaceId,
      membershipId: membership.id,
      membershipRole: membership.role,
      folderId: link.task.folderId,
      userId: user.id,
      createdById: link.task.createdById,
    });
    if (writeDenied) return writeDenied;
  }

  const removed = await mutateIfTaskUnchanged(
    link.task,
    link.task.folder.updatedAt,
    async (tx) => {
      await tx.taskTag.delete({
        where: { taskId_tagId: { taskId, tagId } },
      });
    },
    membership,
  );
  if (!removed) return TASK_CHANGED;

  touched(workspaceId);
  return { ok: true };
}

async function collectFolderDescendantIds(
  workspaceId: string,
  rootId: string,
): Promise<string[]> {
  const all = await prisma.folder.findMany({
    where: { workspaceId },
    select: { id: true, parentId: true },
  });
  const byParent = new Map<string | null, string[]>();
  for (const f of all) {
    const list = byParent.get(f.parentId) ?? [];
    list.push(f.id);
    byParent.set(f.parentId, list);
  }
  const ids: string[] = [];
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    ids.push(id);
    for (const child of byParent.get(id) ?? []) stack.push(child);
  }
  return ids;
}

export async function archiveFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can archive folders." };
  }

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error:
        "This workspace is already archived. Restore it first, or leave the folder as-is.",
    };
  }

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder) return { ok: false, error: "Folder not found." };
  if (isArchived(folder)) {
    return { ok: false, error: "This folder is already archived." };
  }

  const parsed = parseArchiveForm(formData);
  if (parsed.error) return { ok: false, error: parsed.error };

  const ids = await collectFolderDescendantIds(workspaceId, folderId);
  const data = archiveUpdateData({
    userId: user.id,
    visibility: parsed.visibility,
    roles: parsed.roles,
    memberIds: parsed.memberIds,
  });

  await prisma.folder.updateMany({
    where: { id: { in: ids }, workspaceId },
    data,
  });

  touched(workspaceId);
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function unarchiveFolderAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");
  const memberAccess = await membershipOrHidden(
    workspaceId,
    user.id,
    "Folder not found.",
  );
  if (!memberAccess.ok) return memberAccess;
  const membership = memberAccess.membership;
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can restore folders." };
  }

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder) return { ok: false, error: "Folder not found." };

  const ids = await collectFolderDescendantIds(workspaceId, folderId);
  await prisma.folder.updateMany({
    where: { id: { in: ids }, workspaceId },
    data: unarchiveUpdateData(),
  });

  touched(workspaceId);
  revalidatePath("/app/calendar");
  return { ok: true };
}
