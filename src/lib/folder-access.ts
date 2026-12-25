import type { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  accessibleFolderIds,
  canAccessFolder,
  canFolderPermission,
  folderIsOpen,
  localGrantForRole,
  minGrantFlags,
  toFolderAccessRow,
  type FolderAccessRow,
  type FolderPermission,
} from "@/lib/folder-permissions";

export {
  accessibleFolderIds,
  buildFolderVisibility,
  canAccessFolder,
  canFolderPermission,
  folderIsOpen,
  localGrantForRole,
  minGrantFlags,
  toFolderAccessRow,
  userMatchesFolderRoles,
  type FolderAccessRow,
  type FolderGrant,
  type FolderGrantFlags,
  type FolderPermission,
  type FolderVisibility,
  type FolderVisibilityOpts,
} from "@/lib/folder-permissions";

const folderRoleSelect = {
  roleId: true,
  canView: true,
  canClaim: true,
  canReview: true,
  canAdmin: true,
  role: { select: { hideFolders: true } },
} as const;

export async function loadFolderAccessRows(
  workspaceId: string,
): Promise<FolderAccessRow[]> {
  const folders = await prisma.folder.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
    include: {
      requiredRoles: {
        select: folderRoleSelect,
      },
    },
  });
  return folders.map((folder) => toFolderAccessRow(folder));
}

export async function loadUserCustomRoleIds(
  membershipId: string,
): Promise<Set<string>> {
  const rows = await prisma.membershipRole.findMany({
    where: { membershipId },
    select: { roleId: true },
  });
  return new Set(rows.map((r) => r.roleId));
}

export async function loadMembershipFolderAccess(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
}): Promise<{
  folders: FolderAccessRow[];
  byId: Map<string, FolderAccessRow>;
  userRoleIds: Set<string>;
  membershipRole: Role | null;
  accessibleFolderIds: Set<string>;
}> {
  const membershipRole =
    opts.membershipRole ??
    (
      await prisma.membership.findUnique({
        where: { id: opts.membershipId },
        select: { role: true },
      })
    )?.role ??
    null;
  const [folders, userRoleIds] = await Promise.all([
    loadFolderAccessRows(opts.workspaceId),
    loadUserCustomRoleIds(opts.membershipId),
  ]);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  return {
    folders,
    byId,
    userRoleIds,
    membershipRole,
    accessibleFolderIds: accessibleFolderIds(folders, userRoleIds, {
      membershipRole,
    }),
  };
}

export async function assertCanAccessFolder(opts: {
  workspaceId: string;
  folderId: string;
  membershipId: string;
  membershipRole?: Role | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  return assertFolderPermission({ ...opts, permission: "view" });
}

export async function assertFolderPermission(opts: {
  workspaceId: string;
  folderId: string;
  membershipId: string;
  membershipRole?: Role | null;
  permission: FolderPermission;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await loadMembershipFolderAccess(opts);
  if (!access.byId.has(opts.folderId)) {
    return { ok: false, error: "Folder not found." };
  }
  if (
    !canFolderPermission(
      opts.folderId,
      access.byId,
      access.userRoleIds,
      opts.permission,
      { membershipRole: access.membershipRole },
    )
  ) {
    const error =
      opts.permission === "claim"
        ? "You can’t claim tasks in this folder."
        : opts.permission === "review"
          ? "You can’t review tasks in this folder."
          : opts.permission === "admin"
            ? "You can’t manage this folder."
            : "You don’t have access to this folder.";
    return { ok: false, error };
  }
  return { ok: true };
}

function folderRowIsRestricted(folder: FolderAccessRow) {
  return folder.alwaysAccessible || !folderIsOpen(folder);
}

async function writeClampedFolder(
  folderId: string,
  parent: FolderAccessRow,
) {
  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
    include: { requiredRoles: true },
  });
  if (!folder) return;
  const child = toFolderAccessRow(folder);
  if (!folderRowIsRestricted(parent) && !folderRowIsRestricted(child)) return;

  const roleIds = new Set([
    ...parent.grants.map((grant) => grant.roleId),
    ...child.grants.map((grant) => grant.roleId),
  ]);
  const nextGrants: Array<{
    roleId: string;
    canView: boolean;
    canClaim: boolean;
    canReview: boolean;
    canAdmin: boolean;
  }> = [];
  if (folderRowIsRestricted(parent) || folderRowIsRestricted(child)) {
    const ids =
      folderIsOpen(child) && !child.alwaysAccessible
        ? parent.grants.map((grant) => grant.roleId)
        : [...roleIds];
    for (const roleId of ids) {
      const next = minGrantFlags(
        localGrantForRole(child, roleId),
        localGrantForRole(parent, roleId),
      );
      if (!next.canView) continue;
      nextGrants.push({ roleId, ...next });
    }
  }

  await prisma.$transaction([
    prisma.folderRole.deleteMany({ where: { folderId } }),
    ...(nextGrants.length > 0
      ? [
          prisma.folderRole.createMany({
            data: nextGrants.map((grant) => ({ folderId, ...grant })),
          }),
        ]
      : []),
    prisma.folder.update({
      where: { id: folderId },
      data: {
        hideFromUnauthorized:
          parent.alwaysAccessible || folderRowIsRestricted(parent)
            ? true
            : nextGrants.length === 0
              ? child.hideFromUnauthorized
              : true,
        alwaysAccessible: parent.alwaysAccessible
          ? true
          : child.alwaysAccessible && !folderRowIsRestricted(parent),
      },
    }),
  ]);
}

export async function clampFolderTreeToParent(
  workspaceId: string,
  folderId: string,
) {
  const folders = await loadFolderAccessRows(workspaceId);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const folder = byId.get(folderId);
  if (!folder?.parentId) return;
  const parent = byId.get(folder.parentId);
  if (!parent) return;
  await writeClampedFolder(folderId, parent);

  const children = folders.filter((row) => row.parentId === folderId);
  for (const child of children) {
    await clampFolderTreeToParent(workspaceId, child.id);
  }
}

export async function cascadeFolderRestrictions(
  workspaceId: string,
  folderId: string,
) {
  const folders = await loadFolderAccessRows(workspaceId);
  const children = folders.filter((row) => row.parentId === folderId);
  for (const child of children) {
    await clampFolderTreeToParent(workspaceId, child.id);
  }
}

export async function filterTasksByFolderPermission<
  T extends { workspaceId: string; folderId: string },
>(
  userId: string,
  tasks: T[],
  permission: FolderPermission = "view",
): Promise<T[]> {
  if (tasks.length === 0) return tasks;
  const workspaceIds = [...new Set(tasks.map((task) => task.workspaceId))];
  const memberships = await prisma.membership.findMany({
    where: { userId, workspaceId: { in: workspaceIds } },
    select: { id: true, workspaceId: true, role: true },
  });
  const allowed = new Map<string, Set<string>>();
  await Promise.all(
    memberships.map(async (membership) => {
      const access = await loadMembershipFolderAccess({
        workspaceId: membership.workspaceId,
        membershipId: membership.id,
        membershipRole: membership.role,
      });
      const ids = new Set<string>();
      for (const folderId of access.byId.keys()) {
        if (
          canFolderPermission(
            folderId,
            access.byId,
            access.userRoleIds,
            permission,
            { membershipRole: membership.role },
          )
        ) {
          ids.add(folderId);
        }
      }
      allowed.set(membership.workspaceId, ids);
    }),
  );
  return tasks.filter((task) =>
    allowed.get(task.workspaceId)?.has(task.folderId),
  );
}

export async function filterTasksByFolderView<
  T extends { workspaceId: string; folderId: string },
>(userId: string, tasks: T[]): Promise<T[]> {
  return filterTasksByFolderPermission(userId, tasks, "view");
}

export type RoleActivityUnread = {
  roleId: string;
  roleName: string;
  count: number;
};

/**
 * Per-user, per-role unread task counts: tasks created after lastSeenAt
 * in folders that list this role as required and that the member can view.
 */
export async function getRoleActivityUnread(
  userId: string,
  workspaceId: string,
  userRoleIds: ReadonlySet<string>,
): Promise<RoleActivityUnread[]> {
  if (userRoleIds.size === 0) return [];

  const membership = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { id: true, role: true },
  });
  if (!membership) return [];

  const [roles, access] = await Promise.all([
    prisma.workspaceRole.findMany({
      where: {
        workspaceId,
        id: { in: [...userRoleIds] },
      },
      include: {
        folders: { select: { folderId: true, canView: true } },
        seenBy: {
          where: { userId },
          select: { lastSeenAt: true },
          take: 1,
        },
      },
      orderBy: { name: "asc" },
    }),
    loadMembershipFolderAccess({
      workspaceId,
      membershipId: membership.id,
      membershipRole: membership.role,
    }),
  ]);

  const results: RoleActivityUnread[] = [];

  for (const role of roles) {
    const folderIds = role.folders
      .filter(
        (folder) =>
          folder.canView && access.accessibleFolderIds.has(folder.folderId),
      )
      .map((folder) => folder.folderId);
    if (folderIds.length === 0) continue;

    const lastSeenAt = role.seenBy[0]?.lastSeenAt ?? new Date(0);
    const count = await prisma.task.count({
      where: {
        workspaceId,
        folderId: { in: folderIds },
        createdAt: { gt: lastSeenAt },
        deletedAt: null,
        createdById: { not: userId },
      },
    });
    if (count > 0) {
      results.push({ roleId: role.id, roleName: role.name, count });
    }
  }

  return results;
}

export async function markRoleActivitySeen(opts: {
  userId: string;
  roleIds: string[];
}) {
  const unique = [...new Set(opts.roleIds)];
  if (unique.length === 0) return;
  const now = new Date();
  await Promise.all(
    unique.map((roleId) =>
      prisma.workspaceRoleSeen.upsert({
        where: {
          userId_roleId: { userId: opts.userId, roleId },
        },
        create: {
          userId: opts.userId,
          roleId,
          lastSeenAt: now,
        },
        update: { lastSeenAt: now },
      }),
    ),
  );
}