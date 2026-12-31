"use server";

import { BUSY_MESSAGE, withConflictRetry } from "@/lib/db-conflict";
import { orderTopDown } from "@/lib/folder-locks";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import { requireUser } from "@/lib/auth";
import {
  canAccessFolder,
  loadMembershipFolderAccess,
  loadUserCustomRoleIds,
  markRoleActivitySeen,
  type FolderDb,
} from "@/lib/folder-access";
import { prisma } from "@/lib/db";
import { markWorkspaceActivity } from "@/lib/workspace-activity";

import { canManagePeople, requireMembership } from "@/lib/permissions";
import { assertCanCreateCustomRole } from "@/lib/entitlements";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  emptyGrantsHideSaveError,
  folderBelongsToWorkspace,
  folderGrantTransitionNeedsConfirm,
  folderIsOpen,
  planFolderGrantWrite,
  planLegacyFolderGrantChange,
  planMatrixGrantChange,
  restrictedZeroRolesSaveError,
  type FolderGrantFlags,
} from "@/lib/folder-permissions";
import {
  FOLDER_PREVIEW_COOKIE,
  signFolderPreviewCookie,
} from "@/lib/folder-preview";

function touched(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
  void markWorkspaceActivity(workspaceId);
}

export async function createWorkspaceRoleAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins can create roles." };
  }

  const roleGate = await assertCanCreateCustomRole(workspaceId);
  if (!roleGate.ok) return { ok: false, error: roleGate.error };

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Role needs a name." };
  if (name.toLowerCase() === "all") {
    return {
      ok: false,
      error: "“All” is reserved — leave a folder with no roles for everyone.",
    };
  }

  const existing = await prisma.workspaceRole.findFirst({
    where: { workspaceId, name: { equals: name, mode: "insensitive" } },
  });
  if (existing) return { ok: false, error: "That role already exists." };

  await prisma.workspaceRole.create({
    data: { workspaceId, name },
  });

  touched(workspaceId);
  return { ok: true };
}

export async function deleteWorkspaceRoleAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const roleId = String(formData.get("roleId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins can delete roles." };
  }

  const role = await prisma.workspaceRole.findFirst({
    where: { id: roleId, workspaceId },
  });
  if (!role) return { ok: false, error: "Role not found." };

  try {
    await withConflictRetry(() => prisma.$transaction(async (tx) => {
    const now = new Date();
    // Memberships, then folders from the top down, then grants and the role:
    // the order a template apply takes them in.
    await tx.$executeRaw`SELECT m.id FROM "Membership" m JOIN "MembershipRole" mr ON mr."membershipId" = m.id WHERE mr."roleId" = ${roleId} ORDER BY m.id FOR UPDATE OF m`;
    const granted = await tx.folderRole.findMany({
      where: { roleId, folder: { workspaceId } },
      select: { folderId: true },
    });
    for (const id of await orderTopDown(tx, workspaceId, granted.map((g) => g.folderId))) {
      await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${id} FOR UPDATE`;
    }
    // Writes already past their checks compare these stamps and stop.
    await tx.membership.updateMany({
      where: { workspaceId, customRoles: { some: { roleId } } },
      data: { updatedAt: now },
    });
    await tx.folder.updateMany({
      where: { workspaceId, requiredRoles: { some: { roleId } } },
      data: { updatedAt: now },
    });
    // A folder with no grants and not marked restricted is open to everyone.
    // Losing its only role must not do that.
    await tx.folder.updateMany({
      where: {
        workspaceId,
        requiredRoles: { some: { roleId }, every: { roleId } },
      },
      data: { hideFromUnauthorized: true },
    });
    await tx.workspaceRole.delete({ where: { id: roleId } });
    }));
  } catch (error) {
    console.error("[roles:delete]", error);
    const busy = error instanceof Error && error.message === BUSY_MESSAGE;
    return {
      ok: false,
      error: busy ? BUSY_MESSAGE : "Could not delete that role. Nothing was changed.",
    };
  }
  touched(workspaceId);
  return { ok: true };
}

export async function setMemberCustomRolesAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const memberUserId = String(formData.get("memberUserId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins can assign roles." };
  }

  const target = await prisma.membership.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: memberUserId },
    },
  });
  if (!target) return { ok: false, error: "Member not found." };

  const roleIds = formData
    .getAll("roleId")
    .map((v) => String(v).trim())
    .filter(Boolean);

  const validRoles = await prisma.workspaceRole.findMany({
    where: { workspaceId, id: { in: roleIds } },
    select: { id: true },
  });
  const validIds = new Set(validRoles.map((r) => r.id));

  try {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    const actor = await tx.membership.findUnique({
      where: { id: membership.id },
      select: { role: true, userId: true },
    });
    if (!actor || actor.userId !== user.id || !canManagePeople(actor.role)) {
      throw new Error("Only admins can assign roles.");
    }
    await tx.membershipRole.deleteMany({ where: { membershipId: target.id } });
    if (validIds.size > 0) {
      await tx.membershipRole.createMany({
        data: [...validIds].map((roleId) => ({
          membershipId: target.id,
          roleId,
        })),
      });
    }
    await tx.membership.update({
      where: { id: target.id },
      data: { updatedAt: new Date() },
    });
  });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not assign roles.";
    return { ok: false, error: message };
  }

  const { syncWorkspaceSideChats } = await import("@/lib/side-chats");
  await syncWorkspaceSideChats(workspaceId);
  touched(workspaceId);
  return { ok: true };
}

export async function setFolderRolesAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  const { assertFolderPermission } = await import("@/lib/folder-access");
  const folderAdmin = await assertFolderPermission({
    workspaceId,
    folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
    permission: "admin",
  });
  if (!canManagePeople(membership.role) && !folderAdmin.ok) {
    return { ok: false, error: "Only admins can set folder roles." };
  }
  const workspaceAdmin = canManagePeople(membership.role);

  const folder = await prisma.folder.findFirst({
    where: { id: folderId, workspaceId },
  });
  if (!folder || !folderBelongsToWorkspace(folder, workspaceId)) {
    return { ok: false, error: "Folder not found." };
  }

  const access = String(formData.get("access") ?? "all").trim().toLowerCase();
  const roleIds =
    access === "all"
      ? []
      : formData
          .getAll("roleId")
          .map((v) => String(v).trim())
          .filter(Boolean);

  const validRoles =
    roleIds.length > 0
      ? await prisma.workspaceRole.findMany({
          where: { workspaceId, id: { in: roleIds } },
          select: { id: true },
        })
      : [];
  const validIds = validRoles.map((r) => r.id);
  const zeroRolesError = restrictedZeroRolesSaveError(access, validIds);
  if (zeroRolesError) {
    return { ok: false, error: zeroRolesError };
  }
  const hideRequested =
    String(formData.get("hideFromUnauthorized") ?? "0") === "1";
  const hideError = emptyGrantsHideSaveError(access, hideRequested);
  if (hideError) {
    return { ok: false, error: hideError };
  }

  const [workspaceRoles, existingGrants] = await Promise.all([
    prisma.workspaceRole.findMany({
      where: { workspaceId },
      select: { id: true },
    }),
    prisma.folderRole.findMany({ where: { folderId } }),
  ]);
  const existingByRole = new Map(
    existingGrants.map((row) => [
      row.roleId,
      {
        canView: row.canView,
        canClaim: row.canClaim,
        canReview: row.canReview,
        canAdmin: row.canAdmin,
      },
    ]),
  );
  const folderOpen = folderIsOpen({
    grants: existingGrants.map((row) => ({
      roleId: row.roleId,
      canView: row.canView,
      canClaim: row.canClaim,
      canReview: row.canReview,
      canAdmin: row.canAdmin,
    })),
    requiredRoleIds: existingGrants
      .filter((row) => row.canView)
      .map((row) => row.roleId),
    hideFromUnauthorized: folder.hideFromUnauthorized,
  });
  const planned = planLegacyFolderGrantChange({
    roleIds: workspaceRoles.map((role) => role.id),
    existingGrants: existingByRole,
    folderOpen,
    access,
    selectedRoleIds: validIds,
  });

  const escalation = await folderAdminEscalationError({
    workspaceAdmin,
    membershipId: membership.id,
    folderId,
    folderOpen,
    allOpen: planned.allOpen,
    nextGrants: planned.grants,
    existingGrants: existingByRole,
  });
  if (escalation) return { ok: false, error: escalation };

  const parentBlock = await parentGrantLimitError({
    workspaceAdmin,
    workspaceId,
    folderId,
    parentId: folder.parentId,
    nextGrants: planned.grants,
    allOpen: planned.allOpen,
  });
  if (parentBlock?.reject) return { ok: false, error: parentBlock.error };

  const nextAlwaysAccessible = workspaceAdmin
    ? String(formData.get("alwaysAccessible") ?? "0") === "1"
    : folder.alwaysAccessible;
  const nextAlwaysVisible = workspaceAdmin
    ? String(formData.get("alwaysVisible") ?? "0") === "1"
    : folder.alwaysVisible;
  const reviewExpand = workspaceAdmin
    ? reviewOrAdminExpanded(existingByRole, planned.grants)
    : false;
  const turningOffAlways =
    folder.alwaysAccessible && !nextAlwaysAccessible;
  const confirm = await boundFolderConfirm({
    formData,
    workspaceId,
    folderId,
    folderOpen: folderOpen || folder.alwaysAccessible,
    allOpen: planned.allOpen,
    losingRoleIds: planned.losingRoleIds,
    grants: planned.grants,
    alwaysAccessible: nextAlwaysAccessible,
    hideFromUnauthorized: folder.hideFromUnauthorized,
    alwaysVisible: nextAlwaysVisible,
    expansion: Boolean(parentBlock?.needsConfirm || reviewExpand || turningOffAlways),
  });
  if (confirm) return confirm;

  try {
    await writeFolderGrantPlan({
      workspaceId,
      folderId,
      grants: planned.grants,
      allOpen: planned.allOpen,
      extraFolderData: {
        alwaysVisible: nextAlwaysVisible,
        alwaysAccessible: nextAlwaysAccessible,
        hideFromUnauthorized:
          planned.allOpen
            ? false
            : folderIsOpen({
                  grants: existingGrants,
                  requiredRoleIds: existingGrants
                    .filter((grant) => grant.canView)
                    .map((grant) => grant.roleId),
                  hideFromUnauthorized: folder.hideFromUnauthorized,
                })
              ? true
              : hideRequested || planned.grants.size === 0,
      },
      expectedUpdatedAt: (() => {
        const raw = String(formData.get("expectedUpdatedAt") ?? "").trim();
        if (!raw) throw new Error("This folder changed. Reload and try again.");
        return new Date(raw);
      })(),
      revalidate: {
        workspaceAdmin,
        membershipId: membership.id,
        actorId: user.id,
        formData,
      },
      legacyPlan: {
        roleIds: workspaceRoles.map((role) => role.id),
        access,
        selectedRoleIds: validIds,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not save folder roles.";
    return { ok: false, error: message };
  }
  return { ok: true };
}

export async function setWorkspaceRoleHideFoldersAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const roleId = String(formData.get("roleId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins can update roles." };
  }

  const role = await prisma.workspaceRole.findFirst({
    where: { id: roleId, workspaceId },
  });
  if (!role) return { ok: false, error: "Role not found." };

  try {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    const actor = await tx.membership.findUnique({
      where: { id: membership.id },
      select: { role: true, userId: true },
    });
    if (!actor || actor.userId !== user.id || !canManagePeople(actor.role)) {
      throw new Error("Only admins can update roles.");
    }
    await tx.workspaceRole.update({
      where: { id: roleId },
      data: {
        hideFolders: String(formData.get("hideFolders") ?? "0") === "1",
      },
    });
    const holders = await tx.membershipRole.findMany({
      where: { roleId },
      select: { membershipId: true },
    });
    if (holders.length > 0) {
      await tx.membership.updateMany({
        where: { id: { in: holders.map((row) => row.membershipId) } },
        data: { updatedAt: new Date() },
      });
    }
  });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not update that role.";
    return { ok: false, error: message };
  }

  touched(workspaceId);
  return { ok: true };
}

function flag(formData: FormData, name: string) {
  return String(formData.get(name) ?? "0") === "1";
}

async function folderAdminEscalationError(opts: {
  workspaceAdmin: boolean;
  membershipId: string;
  folderId: string;
  folderOpen: boolean;
  allOpen: boolean;
  nextGrants: Map<string, FolderGrantFlags>;
  existingGrants: Map<string, FolderGrantFlags>;
  db?: FolderDb;
}): Promise<string | null> {
  if (opts.workspaceAdmin) return null;
  if (!opts.folderOpen && opts.allOpen) {
    return "Only workspace admins can reopen a restricted folder to everyone.";
  }
  const actorRoleIds = await loadUserCustomRoleIds(
    opts.membershipId,
    opts.db ?? prisma,
  );
  const heldView =
    opts.folderOpen ||
    [...actorRoleIds].some(
      (roleId) => opts.existingGrants.get(roleId)?.canView,
    );
  const heldClaim =
    opts.folderOpen ||
    [...actorRoleIds].some(
      (roleId) => opts.existingGrants.get(roleId)?.canClaim,
    );
  const heldReview = [...actorRoleIds].some(
    (roleId) => opts.existingGrants.get(roleId)?.canReview,
  );
  const heldAdmin = [...actorRoleIds].some(
    (roleId) => opts.existingGrants.get(roleId)?.canAdmin,
  );
  for (const [roleId, next] of opts.nextGrants) {
    const before = opts.folderOpen
      ? { canView: true, canClaim: true, canReview: false, canAdmin: false }
      : (opts.existingGrants.get(roleId) ?? {
          canView: false,
          canClaim: false,
          canReview: false,
          canAdmin: false,
        });
    if (next.canView && !before.canView) {
      return "Folder admins can’t grant view beyond what this folder already grants that role.";
    }
    if (next.canClaim && !before.canClaim) {
      return "Folder admins can’t grant claim beyond what this folder already grants that role.";
    }
    if (next.canReview && !before.canReview) {
      return "Folder admins can’t grant review to a role that does not already hold review.";
    }
    if (next.canAdmin && !before.canAdmin) {
      return "Folder admins can’t grant admin to a role that does not already hold admin.";
    }
    if (next.canView && !heldView) {
      return "Folder admins can’t grant view they don’t hold.";
    }
    if (next.canClaim && !heldClaim) {
      return "Folder admins can’t grant claim they don’t hold.";
    }
    if (next.canReview && !heldReview) {
      return "Folder admins can’t grant review they don’t hold.";
    }
    if (next.canAdmin && !heldAdmin) {
      return "Folder admins can’t grant admin beyond what they hold.";
    }
  }
  return null;
}

function reviewOrAdminExpanded(
  existing: Map<string, FolderGrantFlags>,
  next: Map<string, FolderGrantFlags>,
) {
  for (const [roleId, grant] of next) {
    const before = existing.get(roleId);
    if (grant.canReview && !before?.canReview) return true;
    if (grant.canAdmin && !before?.canAdmin) return true;
  }
  return false;
}

async function parentGrantLimitError(opts: {
  workspaceAdmin: boolean;
  workspaceId: string;
  folderId: string;
  parentId: string | null;
  nextGrants: Map<string, FolderGrantFlags>;
  allOpen: boolean;
  db?: FolderDb;
}): Promise<{ reject: boolean; needsConfirm: boolean; error: string } | null> {
  if (!opts.parentId) return null;
  const { loadFolderAccessRows, localGrantForRole, minGrantFlags } = await import(
    "@/lib/folder-access"
  );
  const folders = await loadFolderAccessRows(opts.workspaceId, opts.db ?? prisma);
  const parent = folders.find((row) => row.id === opts.parentId);
  if (!parent) return null;
  const parentRestricted = folders.some((row) => {
    let current: typeof row | undefined = parent;
    const seen = new Set<string>();
    while (current) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      if (!current.alwaysAccessible && !folderIsOpen(current)) return true;
      current = current.parentId
        ? folders.find((folder) => folder.id === current?.parentId)
        : undefined;
    }
    return false;
  });
  if (!parentRestricted) return null;
  if (opts.allOpen) {
    if (!opts.workspaceAdmin) {
      return {
        reject: true,
        needsConfirm: false,
        error: "Folder admins can’t reopen a folder beyond its parent.",
      };
    }
    return {
      reject: false,
      needsConfirm: true,
      error: "This grants access beyond the parent folder.",
    };
  }
  for (const [roleId, next] of opts.nextGrants) {
    let parentGrant = parent.alwaysAccessible
      ? { canView: true, canClaim: true, canReview: true, canAdmin: true }
      : localGrantForRole(parent, roleId);
    let ancestor = parent.parentId
      ? folders.find((row) => row.id === parent.parentId)
      : undefined;
    const seen = new Set<string>([parent.id]);
    while (ancestor && !seen.has(ancestor.id)) {
      seen.add(ancestor.id);
      if (!ancestor.alwaysAccessible) {
        parentGrant = minGrantFlags(
          parentGrant,
          localGrantForRole(ancestor, roleId),
        );
      }
      ancestor = ancestor.parentId
        ? folders.find((row) => row.id === ancestor?.parentId)
        : undefined;
    }
    if (
      (next.canView && !parentGrant.canView) ||
      (next.canClaim && !parentGrant.canClaim) ||
      (next.canReview && !parentGrant.canReview) ||
      (next.canAdmin && !parentGrant.canAdmin)
    ) {
      if (!opts.workspaceAdmin) {
        return {
          reject: true,
          needsConfirm: false,
          error: "Folder admins can’t grant access beyond the parent folder.",
        };
      }
      return {
        reject: false,
        needsConfirm: true,
        error: "This grants access beyond the parent folder.",
      };
    }
  }
  return null;
}

function plannedGrantWriteMatchesCurrent(opts: {
  existing: Map<string, FolderGrantFlags>;
  planned: Map<string, FolderGrantFlags>;
  allOpen: boolean;
  folderOpen: boolean;
  alwaysAccessible: boolean;
  nextAlwaysAccessible: boolean;
  alwaysVisible: boolean;
  nextAlwaysVisible: boolean;
}) {
  if (opts.alwaysAccessible !== opts.nextAlwaysAccessible) return false;
  if (opts.alwaysVisible !== opts.nextAlwaysVisible) return false;
  if (opts.allOpen !== opts.folderOpen) return false;
  if (opts.existing.size !== opts.planned.size) return false;
  for (const [roleId, grant] of opts.planned) {
    const current = opts.existing.get(roleId);
    if (
      !current ||
      current.canView !== grant.canView ||
      current.canClaim !== grant.canClaim ||
      current.canReview !== grant.canReview ||
      current.canAdmin !== grant.canAdmin
    ) {
      return false;
    }
  }
  return true;
}

async function boundFolderConfirm(opts: {
  formData: FormData;
  workspaceId: string;
  folderId: string;
  folderOpen: boolean;
  allOpen: boolean;
  losingRoleIds: string[];
  grants: Map<string, FolderGrantFlags>;
  alwaysAccessible: boolean;
  hideFromUnauthorized: boolean;
  alwaysVisible: boolean;
  expansion: boolean;
  matrixIntent?: { roleId: string; next: FolderGrantFlags };
  consume?: boolean;
  db?: FolderDb;
}): Promise<ActionResult | null> {
  const db = opts.db ?? prisma;
  const {
    folderGrantConfirmKey,
    folderGrantConfirmIssuedAt,
    folderGrantConfirmMatches,
    folderGrantMemberLosers,
  } = await import("@/lib/folder-grant-confirm");
  const folderStamp = await db.folder.findUnique({
    where: { id: opts.folderId },
    select: {
      updatedAt: true,
      alwaysAccessible: true,
      alwaysVisible: true,
      hideFromUnauthorized: true,
      requiredRoles: true,
    },
  });
  const folderUpdatedAt = folderStamp?.updatedAt.getTime() ?? 0;
  const confirmUser = await requireUser();
  const confirmStore = await cookies();
  const confirmSecret =
    confirmStore.get("rowgon_session")?.value ??
    confirmStore.get("tidework_session")?.value ??
    process.env.SESSION_SECRET ??
    process.env.AUTH_SECRET ??
    "";
  if (!confirmSecret) {
    return {
      ok: false,
      error: "Could not confirm this folder change. Sign in again.",
    };
  }
  const confirmStillApplies = async (
    submitted: string,
    confirmInput: {
      workspaceId: string;
      actorId: string;
      folderId: string;
      grants: Array<{ roleId: string } & FolderGrantFlags>;
      allOpen: boolean;
      alwaysAccessible: boolean;
      alwaysVisible: boolean;
      hideFromUnauthorized: boolean;
      losers: string[];
      roleId?: string;
      next?: FolderGrantFlags;
      folderUpdatedAt: number;
    },
  ) => {
    if (!folderGrantConfirmMatches(submitted, confirmInput, confirmSecret)) {
      return false;
    }
    const issuedAt = folderGrantConfirmIssuedAt(submitted);
    if (issuedAt !== folderUpdatedAt) return false;
    if (!opts.consume) return true;
    const { consumeFolderGrantConfirm } = await import("@/lib/folder-grant-confirm");
    return consumeFolderGrantConfirm(submitted, db);
  };
  const { planFolderGrantWrite } = await import("@/lib/folder-permissions");
  const plan = planFolderGrantWrite({
    grants: opts.grants,
    allOpen: opts.allOpen,
  });
  const losers = await folderGrantMemberLosers({
    workspaceId: opts.workspaceId,
    folderId: opts.folderId,
    next: {
      hideFromUnauthorized: plan.hideFromUnauthorized,
      alwaysAccessible: opts.alwaysAccessible,
      alwaysVisible: opts.alwaysVisible,
      grants: plan.grants,
    },
    db,
  });
  const needs =
    opts.expansion ||
    losers.length > 0 ||
    folderGrantTransitionNeedsConfirm({
      folderOpen: opts.folderOpen,
      allOpen: opts.allOpen,
      losingRoleIds: opts.losingRoleIds,
    });
  const submittedEarly = String(opts.formData.get("confirmRestrict") ?? "");
  if (!needs) {
    if (!submittedEarly) return null;
    if (
      await confirmStillApplies(submittedEarly, {
        workspaceId: opts.workspaceId,
        actorId: confirmUser.id,
        folderId: opts.folderId,
        grants: plan.grants,
        allOpen: opts.allOpen,
        alwaysAccessible: opts.alwaysAccessible,
        alwaysVisible: opts.alwaysVisible,
        hideFromUnauthorized: plan.hideFromUnauthorized,
        losers,
        roleId: opts.matrixIntent?.roleId,
        next: opts.matrixIntent?.next,
        folderUpdatedAt,
      })
    ) {
      return null;
    }
    return {
      ok: false,
      error: "That confirmation is no longer valid.",
    };
  }
  const base = await folderGrantConfirmError({
    workspaceId: opts.workspaceId,
    folderOpen: opts.folderOpen,
    allOpen: opts.allOpen,
    losingRoleIds: opts.losingRoleIds,
  });
  const memberText =
    losers.length > 0 ? ` Members who lose access: ${losers.join("; ")}.` : "";
  const error = `${base}${memberText}`;
  const confirmInput = {
    workspaceId: opts.workspaceId,
    actorId: confirmUser.id,
    folderId: opts.folderId,
    grants: plan.grants,
    allOpen: opts.allOpen,
    alwaysAccessible: opts.alwaysAccessible,
    alwaysVisible: opts.alwaysVisible,
    hideFromUnauthorized: plan.hideFromUnauthorized,
    losers,
    message: error,
    roleId: opts.matrixIntent?.roleId,
    next: opts.matrixIntent?.next,
    folderUpdatedAt,
  };
  const confirmKey = folderGrantConfirmKey(confirmInput, confirmSecret);
  const submitted = String(opts.formData.get("confirmRestrict") ?? "");
  if (await confirmStillApplies(submitted, confirmInput)) {
    return null;
  }
  return {
    ok: false,
    needsConfirm: true,
    confirmKey,
    error,
  };
}

async function folderGrantConfirmError(opts: {
  workspaceId: string;
  folderOpen: boolean;
  allOpen: boolean;
  losingRoleIds: string[];
}): Promise<string> {
  const parts: string[] = [];
  if (!opts.folderOpen && opts.allOpen) {
    parts.push("This reopens the folder to everyone.");
  } else {
    parts.push("This restricts the folder.");
  }
  if (opts.losingRoleIds.length > 0) {
    const losingRoles = await prisma.workspaceRole.findMany({
      where: { workspaceId: opts.workspaceId, id: { in: opts.losingRoleIds } },
      select: { name: true },
      orderBy: { name: "asc" },
    });
    parts.push(`${losingRoles.map((row) => row.name).join(", ")} will lose access.`);
  }
  if (opts.folderOpen && !opts.allOpen) {
    const unroled = await prisma.membership.findMany({
      where: {
        workspaceId: opts.workspaceId,
        role: { in: ["EDITOR", "MEMBER"] },
        customRoles: { none: {} },
        user: { deletedAt: null },
      },
      select: { user: { select: { username: true } } },
    });
    const names = unroled
      .map((row) => row.user.username)
      .sort((a, b) => a.localeCompare(b));
    if (names.length > 0) {
      parts.push(`Members with no custom role: ${names.join(", ")}.`);
    }
  }
  return parts.join(" ");
}

async function writeFolderGrantPlan(opts: {
  workspaceId: string;
  folderId: string;
  grants: Map<string, FolderGrantFlags>;
  allOpen: boolean;
  extraFolderData?: {
    alwaysVisible?: boolean;
    alwaysAccessible?: boolean;
    hideFromUnauthorized?: boolean;
  };
  mergeRole?: { roleId: string; next: FolderGrantFlags; roleIds: string[] };
  expectedUpdatedAt?: Date;
  revalidate?: {
    workspaceAdmin: boolean;
    membershipId: string;
    actorId: string;
    formData: FormData;
  };
  legacyPlan?: {
    roleIds: string[];
    access: string;
    selectedRoleIds: string[];
  };
}) {
  await withConflictRetry(() => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${opts.folderId} FOR UPDATE`;
    const lockedFolder = await tx.folder.findUniqueOrThrow({
      where: { id: opts.folderId },
    });
    if (!opts.expectedUpdatedAt) {
      throw new Error("This folder changed. Reload and try again.");
    }
    if (lockedFolder.updatedAt.getTime() !== opts.expectedUpdatedAt.getTime()) {
      throw new Error("This folder changed. Reload and try again.");
    }
    let grants = opts.grants;
    let allOpen = opts.allOpen;
    if (opts.legacyPlan) {
      const current = await tx.folderRole.findMany({
        where: { folderId: opts.folderId },
      });
      const existingGrants = new Map(
        current.map((row) => [
          row.roleId,
          {
            canView: row.canView,
            canClaim: row.canClaim,
            canReview: row.canReview,
            canAdmin: row.canAdmin,
          },
        ]),
      );
      const folderOpen = folderIsOpen({
        grants: current,
        requiredRoleIds: current.filter((row) => row.canView).map((row) => row.roleId),
        hideFromUnauthorized: lockedFolder.hideFromUnauthorized,
      });
      const planned = planLegacyFolderGrantChange({
        roleIds: opts.legacyPlan.roleIds,
        existingGrants,
        folderOpen,
        access: opts.legacyPlan.access,
        selectedRoleIds: opts.legacyPlan.selectedRoleIds,
      });
      grants = planned.grants;
      allOpen = planned.allOpen;
    }
    if (opts.mergeRole) {
      const current = await tx.folderRole.findMany({
        where: { folderId: opts.folderId },
      });
      const existingGrants = new Map(
        current.map((row) => [
          row.roleId,
          {
            canView: row.canView,
            canClaim: row.canClaim,
            canReview: row.canReview,
            canAdmin: row.canAdmin,
          },
        ]),
      );
      const folder = await tx.folder.findUniqueOrThrow({
        where: { id: opts.folderId },
      });
      const folderOpen =
        !folder.alwaysAccessible &&
        folderIsOpen({
          grants: current,
          requiredRoleIds: current.filter((row) => row.canView).map((row) => row.roleId),
          hideFromUnauthorized: folder.hideFromUnauthorized,
        });
      const planned = planMatrixGrantChange({
        roleIds: opts.mergeRole.roleIds,
        existingGrants,
        folderOpen,
        roleId: opts.mergeRole.roleId,
        next: opts.mergeRole.next,
      });
      grants = planned.grants;
      allOpen = planned.allOpen;
    }
    const plan = planFolderGrantWrite({
      grants,
      allOpen,
    });
    if (opts.revalidate) {
      const actorMembership = await tx.membership.findUnique({
        where: { id: opts.revalidate.membershipId },
        select: { role: true, userId: true },
      });
      if (!actorMembership || actorMembership.userId !== opts.revalidate.actorId) {
        throw new Error("Only admins can set folder roles.");
      }
      const workspaceAdmin = canManagePeople(actorMembership.role);
      const existing = await tx.folderRole.findMany({
        where: { folderId: opts.folderId },
      });
      const existingGrants = new Map(
        existing.map((row) => [
          row.roleId,
          {
            canView: row.canView,
            canClaim: row.canClaim,
            canReview: row.canReview,
            canAdmin: row.canAdmin,
          },
        ]),
      );
      const folderOpen = folderIsOpen({
        grants: existing,
        requiredRoleIds: existing.filter((row) => row.canView).map((row) => row.roleId),
        hideFromUnauthorized: lockedFolder.hideFromUnauthorized,
      });
      const escalation = await folderAdminEscalationError({
        workspaceAdmin,
        membershipId: opts.revalidate.membershipId,
        folderId: opts.folderId,
        folderOpen,
        allOpen,
        nextGrants: grants,
        existingGrants,
        db: tx,
      });
      if (escalation) throw new Error(escalation);
      const parentBlock = await parentGrantLimitError({
        workspaceAdmin,
        workspaceId: opts.workspaceId,
        folderId: opts.folderId,
        parentId: lockedFolder.parentId,
        nextGrants: grants,
        allOpen,
        db: tx,
      });
      if (parentBlock?.reject) throw new Error(parentBlock.error);
      const confirm = await boundFolderConfirm({
        formData: opts.revalidate.formData,
        workspaceId: opts.workspaceId,
        folderId: opts.folderId,
        folderOpen: folderOpen || lockedFolder.alwaysAccessible,
        allOpen: opts.mergeRole ? opts.allOpen : allOpen,
        losingRoleIds: [],
        grants: opts.mergeRole ? opts.grants : grants,
        alwaysAccessible:
          opts.extraFolderData?.alwaysAccessible ?? lockedFolder.alwaysAccessible,
        hideFromUnauthorized: lockedFolder.hideFromUnauthorized,
        alwaysVisible:
          opts.extraFolderData?.alwaysVisible ?? lockedFolder.alwaysVisible,
        expansion: Boolean(parentBlock?.needsConfirm),
        matrixIntent: opts.mergeRole
          ? { roleId: opts.mergeRole.roleId, next: opts.mergeRole.next }
          : undefined,
        consume: true,
        db: tx,
      });
      if (confirm && !confirm.ok) throw new Error(confirm.error);
    }
    await tx.folderRole.deleteMany({ where: { folderId: opts.folderId } });
    if (plan.grants.length > 0) {
      await tx.folderRole.createMany({
        data: plan.grants.map((grant) => ({
          folderId: opts.folderId,
          ...grant,
        })),
      });
    }
    await tx.folder.update({
      where: { id: opts.folderId },
      data: {
        hideFromUnauthorized:
          opts.extraFolderData?.hideFromUnauthorized ?? plan.hideFromUnauthorized,
        ...opts.extraFolderData,
        updatedAt: new Date(),
      },
    });
    const descendants = await tx.folder.findMany({
      where: { workspaceId: opts.workspaceId },
      select: { id: true, parentId: true },
    });
    const childIds = new Set<string>([opts.folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const row of descendants) {
        if (row.parentId && childIds.has(row.parentId) && !childIds.has(row.id)) {
          childIds.add(row.id);
          grew = true;
        }
      }
    }
    childIds.delete(opts.folderId);
    if (childIds.size > 0) {
      await tx.folder.updateMany({
        where: { id: { in: [...childIds] } },
        data: { updatedAt: new Date() },
      });
    }
    const { cascadeFolderRestrictions } = await import("@/lib/folder-access");
    await cascadeFolderRestrictions(opts.workspaceId, opts.folderId, tx);
  }));
  const { syncWorkspaceSideChats } = await import("@/lib/side-chats");
  await syncWorkspaceSideChats(opts.workspaceId);
  touched(opts.workspaceId);
}

export async function setFolderRolePermissionsAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "");
  const roleId = String(formData.get("roleId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  const { assertFolderPermission } = await import("@/lib/folder-access");
  const folderAdmin = await assertFolderPermission({
    workspaceId,
    folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
    permission: "admin",
  });
  if (!canManagePeople(membership.role) && !folderAdmin.ok) {
    return { ok: false, error: "Only admins can set folder permissions." };
  }
  const workspaceAdmin = canManagePeople(membership.role);

  const [folder, role] = await Promise.all([
    prisma.folder.findFirst({ where: { id: folderId, workspaceId } }),
    prisma.workspaceRole.findFirst({ where: { id: roleId, workspaceId } }),
  ]);
  if (!folder || !folderBelongsToWorkspace(folder, workspaceId)) {
    return { ok: false, error: "Folder not found." };
  }
  if (!role) return { ok: false, error: "Role not found." };

  const canView = folder.alwaysAccessible ? true : flag(formData, "canView");
  const next = {
    canView,
    canClaim: canView && flag(formData, "canClaim"),
    canReview: canView && flag(formData, "canReview"),
    canAdmin: canView && flag(formData, "canAdmin"),
  };

  const [roles, existing] = await Promise.all([
    prisma.workspaceRole.findMany({
      where: { workspaceId },
      select: { id: true },
    }),
    prisma.folderRole.findMany({ where: { folderId } }),
  ]);

  const existingGrants = new Map(
    existing.map((row) => [
      row.roleId,
      {
        canView: row.canView,
        canClaim: row.canClaim,
        canReview: row.canReview,
        canAdmin: row.canAdmin,
      },
    ]),
  );
  const folderOpen =
    !folder.alwaysAccessible &&
    folderIsOpen({
      grants: existing.map((row) => ({
        roleId: row.roleId,
        canView: row.canView,
        canClaim: row.canClaim,
        canReview: row.canReview,
        canAdmin: row.canAdmin,
      })),
      requiredRoleIds: existing
        .filter((row) => row.canView)
        .map((row) => row.roleId),
      hideFromUnauthorized: folder.hideFromUnauthorized,
    });
  const planned = planMatrixGrantChange({
    roleIds: roles.map((workspaceRole) => workspaceRole.id),
    existingGrants,
    folderOpen,
    roleId,
    next,
  });

  const escalation = await folderAdminEscalationError({
    workspaceAdmin,
    membershipId: membership.id,
    folderId,
    folderOpen,
    allOpen: planned.allOpen,
    nextGrants: planned.grants,
    existingGrants,
  });
  if (escalation) return { ok: false, error: escalation };

  const parentBlock = await parentGrantLimitError({
    workspaceAdmin,
    workspaceId,
    folderId,
    parentId: folder.parentId,
    nextGrants: planned.grants,
    allOpen: planned.allOpen,
  });
  if (parentBlock?.reject) return { ok: false, error: parentBlock.error };

  const viewOpenToEveryone = folderOpen || folder.alwaysAccessible;

  const reviewExpand = workspaceAdmin
    ? reviewOrAdminExpanded(existingGrants, planned.grants)
    : false;
  const nextAlwaysAccessible = folder.alwaysAccessible;
  const confirm = await boundFolderConfirm({
    formData,
    workspaceId,
    folderId,
    folderOpen: viewOpenToEveryone,
    allOpen: planned.allOpen,
    losingRoleIds: planned.losingRoleIds,
    grants: planned.grants,
    alwaysAccessible: nextAlwaysAccessible,
    hideFromUnauthorized: folder.hideFromUnauthorized,
    alwaysVisible: folder.alwaysVisible,
    expansion: Boolean(
      parentBlock?.needsConfirm ||
        reviewExpand ||
        (folder.alwaysAccessible && !next.canView),
    ),
    matrixIntent: { roleId, next },
  });
  if (confirm) return confirm;
  if (planned.unchangedOpen && !folder.alwaysAccessible) {
    touched(workspaceId);
    return { ok: true };
  }

  try {
    await writeFolderGrantPlan({
      workspaceId,
      folderId,
      grants: planned.grants,
      allOpen: planned.allOpen,
      extraFolderData: undefined,
      mergeRole: {
        roleId,
        next,
        roleIds: roles.map((workspaceRole) => workspaceRole.id),
      },
      expectedUpdatedAt: (() => {
        const raw = String(formData.get("expectedUpdatedAt") ?? "").trim();
        if (!raw) throw new Error("This folder changed. Reload and try again.");
        return new Date(raw);
      })(),
      revalidate: {
        workspaceAdmin,
        membershipId: membership.id,
        actorId: user.id,
        formData,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not save folder permissions.";
    return { ok: false, error: message };
  }
  return { ok: true };
}

export async function setFolderPreviewAction(formData: FormData) {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const memberUserId = String(formData.get("memberUserId") ?? "").trim();
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    redirect(`/app/w/${workspaceId}`);
  }

  const store = await cookies();
  if (!memberUserId) {
    store.delete(FOLDER_PREVIEW_COOKIE);
    redirect(`/app/w/${workspaceId}`);
  }

  const target = await prisma.membership.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: memberUserId },
    },
    select: { userId: true, user: { select: { deletedAt: true } } },
  });
  if (!target || target.userId === user.id || target.user.deletedAt) {
    store.delete(FOLDER_PREVIEW_COOKIE);
    redirect(`/app/w/${workspaceId}`);
  }

  const sessionToken =
    store.get("rowgon_session")?.value ?? store.get("tidework_session")?.value;
  if (!sessionToken) {
    store.delete(FOLDER_PREVIEW_COOKIE);
    redirect(`/app/w/${workspaceId}`);
  }

  store.set(
    FOLDER_PREVIEW_COOKIE,
    signFolderPreviewCookie(workspaceId, target.userId, sessionToken),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60,
    },
  );
  redirect(`/app/w/${workspaceId}?previewAs=${target.userId}`);
}

export async function markRoleActivitySeenAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  const folderId = String(formData.get("folderId") ?? "").trim();
  if (!folderId) return { ok: true };

  const access = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (
    !access.byId.has(folderId) ||
    !canAccessFolder(folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: true };
  }
  const folder = access.byId.get(folderId);
  const roleIds = (folder?.requiredRoleIds ?? []).filter((id) =>
    access.userRoleIds.has(id),
  );
  if (roleIds.length === 0) return { ok: true };

  await markRoleActivitySeen({
    userId: user.id,
    roleIds,
  });

  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app");
  return { ok: true };
}
