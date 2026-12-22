"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import { requireUser } from "@/lib/auth";
import { markRoleActivitySeen } from "@/lib/folder-access";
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
import { FOLDER_PREVIEW_COOKIE } from "@/lib/folder-preview";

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

  await prisma.workspaceRole.delete({ where: { id: roleId } });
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

  await prisma.$transaction([
    prisma.membershipRole.deleteMany({ where: { membershipId: target.id } }),
    ...(validIds.size > 0
      ? [
          prisma.membershipRole.createMany({
            data: [...validIds].map((roleId) => ({
              membershipId: target.id,
              roleId,
            })),
          }),
        ]
      : []),
  ]);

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

  if (
    folderGrantTransitionNeedsConfirm({
      folderOpen,
      allOpen: planned.allOpen,
      losingRoleIds: planned.losingRoleIds,
    }) &&
    String(formData.get("confirmRestrict") ?? "") !== "1"
  ) {
    return {
      ok: false,
      error: await folderGrantConfirmError({
        workspaceId,
        folderOpen,
        allOpen: planned.allOpen,
        losingRoleIds: planned.losingRoleIds,
      }),
    };
  }

  await writeFolderGrantPlan({
    workspaceId,
    folderId,
    grants: planned.grants,
    allOpen: planned.allOpen,
  });
  await prisma.folder.update({
    where: { id: folderId },
    data: {
      hideFromUnauthorized: workspaceAdmin
        ? planned.allOpen
          ? false
          : true
        : planned.allOpen
          ? false
          : true,
      alwaysVisible: workspaceAdmin
        ? String(formData.get("alwaysVisible") ?? "0") === "1"
        : folder.alwaysVisible,
      alwaysAccessible: workspaceAdmin
        ? String(formData.get("alwaysAccessible") ?? "0") === "1"
        : folder.alwaysAccessible,
    },
  });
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

  await prisma.workspaceRole.update({
    where: { id: roleId },
    data: {
      hideFolders: String(formData.get("hideFolders") ?? "0") === "1",
    },
  });

  touched(workspaceId);
  return { ok: true };
}

function flag(formData: FormData, name: string) {
  return String(formData.get(name) ?? "0") === "1";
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
  };
}) {
  const plan = planFolderGrantWrite({
    grants: opts.grants,
    allOpen: opts.allOpen,
  });
  await prisma.$transaction([
    prisma.folderRole.deleteMany({ where: { folderId: opts.folderId } }),
    ...(plan.grants.length > 0
      ? [
          prisma.folderRole.createMany({
            data: plan.grants.map((grant) => ({
              folderId: opts.folderId,
              ...grant,
            })),
          }),
        ]
      : []),
    prisma.folder.update({
      where: { id: opts.folderId },
      data: {
        hideFromUnauthorized: plan.hideFromUnauthorized,
        ...opts.extraFolderData,
      },
    }),
  ]);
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

  const [folder, role] = await Promise.all([
    prisma.folder.findFirst({ where: { id: folderId, workspaceId } }),
    prisma.workspaceRole.findFirst({ where: { id: roleId, workspaceId } }),
  ]);
  if (!folder || !folderBelongsToWorkspace(folder, workspaceId)) {
    return { ok: false, error: "Folder not found." };
  }
  if (!role) return { ok: false, error: "Role not found." };

  const canView = flag(formData, "canView");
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
  const planned = planMatrixGrantChange({
    roleIds: roles.map((workspaceRole) => workspaceRole.id),
    existingGrants,
    folderOpen: folderIsOpen({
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
    }),
    roleId,
    next,
  });

  if (planned.unchangedOpen) {
    touched(workspaceId);
    return { ok: true };
  }

  const folderOpen = folderIsOpen({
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

  if (
    folderGrantTransitionNeedsConfirm({
      folderOpen,
      allOpen: planned.allOpen,
      losingRoleIds: planned.losingRoleIds,
    }) &&
    String(formData.get("confirmRestrict") ?? "") !== "1"
  ) {
    return {
      ok: false,
      error: await folderGrantConfirmError({
        workspaceId,
        folderOpen,
        allOpen: planned.allOpen,
        losingRoleIds: planned.losingRoleIds,
      }),
    };
  }

  await writeFolderGrantPlan({
    workspaceId,
    folderId,
    grants: planned.grants,
    allOpen: planned.allOpen,
  });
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

  store.set(FOLDER_PREVIEW_COOKIE, `${workspaceId}:${target.userId}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60,
  });
  redirect(`/app/w/${workspaceId}?previewAs=${target.userId}`);
}

export async function markRoleActivitySeenAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  await requireMembership(workspaceId, user.id);

  const roleIds = formData
    .getAll("roleId")
    .map((v) => String(v).trim())
    .filter(Boolean);

  if (roleIds.length === 0) return { ok: true };

  const owned = await prisma.workspaceRole.findMany({
    where: { workspaceId, id: { in: roleIds } },
    select: { id: true },
  });

  await markRoleActivitySeen({
    userId: user.id,
    roleIds: owned.map((r) => r.id),
  });

  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app");
  return { ok: true };
}
