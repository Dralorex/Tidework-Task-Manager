import type { Prisma, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

export type FolderDb = Prisma.TransactionClient | typeof prisma;
import {
  accessibleFolderIds,
  canAccessFolder,
  canFolderPermission,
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
  db: FolderDb = prisma,
): Promise<FolderAccessRow[]> {
  const folders = await db.folder.findMany({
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
  db: FolderDb = prisma,
): Promise<Set<string>> {
  const rows = await db.membershipRole.findMany({
    where: { membershipId },
    select: { roleId: true },
  });
  return new Set(rows.map((r) => r.roleId));
}

export async function folderTreeAlwaysAccessible(
  folderId: string,
  db: FolderDb = prisma,
) {
  let currentId: string | null = folderId;
  const seen = new Set<string>();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const folder: { alwaysAccessible: boolean; parentId: string | null } | null =
      await db.folder.findUnique({
        where: { id: currentId },
        select: { alwaysAccessible: true, parentId: true },
      });
    if (!folder) return false;
    if (folder.alwaysAccessible) return true;
    currentId = folder.parentId;
  }
  return false;
}

export async function loadMembershipFolderAccess(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  db?: FolderDb;
}): Promise<{
  folders: FolderAccessRow[];
  byId: Map<string, FolderAccessRow>;
  userRoleIds: Set<string>;
  membershipRole: Role | null;
  accessibleFolderIds: Set<string>;
}> {
  const db = opts.db ?? prisma;
  const membershipRole =
    opts.membershipRole ??
    (
      await db.membership.findUnique({
        where: { id: opts.membershipId },
        select: { role: true },
      })
    )?.role ??
    null;
  const [folders, userRoleIds] = await Promise.all([
    loadFolderAccessRows(opts.workspaceId, db),
    loadUserCustomRoleIds(opts.membershipId, db),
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
    !canAccessFolder(opts.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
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
            : "Folder not found.";
    return { ok: false, error };
  }
  return { ok: true };
}

/**
 * Stored grants stay as written. Effective access is the min of this folder
 * and every ancestor, checked by canFolderPermission.
 */
let clampFailureFolderId: string | null = null;

export function failNextFolderClamp(folderId: string) {
  clampFailureFolderId = folderId;
}

export async function clampFolderTreeToParent(
  workspaceId: string,
  folderId: string,
  db: FolderDb = prisma,
) {
  if (clampFailureFolderId === folderId) {
    clampFailureFolderId = null;
    throw new Error("Could not clamp folder grants after the move.");
  }
  const folder = await db.folder.findFirst({
    where: { id: folderId, workspaceId },
    select: { id: true, parentId: true },
  });
  if (!folder) throw new Error("Folder not found.");
  if (folder.parentId) {
    const parent = await db.folder.findFirst({
      where: { id: folder.parentId, workspaceId },
      select: { id: true },
    });
    if (!parent) throw new Error("Destination folder not found.");
  }
}

export async function cascadeFolderRestrictions(
  workspaceId: string,
  folderId: string,
  db: FolderDb = prisma,
) {
  const folder = await db.folder.findFirst({
    where: { id: folderId, workspaceId },
    select: { id: true },
  });
  if (!folder) throw new Error("Folder not found.");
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

/** Private tags always load for the signed-in viewer, including during preview. */
export async function loadPrivateTagsForViewer(
  workspaceId: string,
  viewerUserId: string,
) {
  const { privateTagWhere } = await import("@/lib/folder-preview");
  return prisma.tag.findMany({
    where: privateTagWhere(workspaceId, viewerUserId),
    orderBy: { name: "asc" },
    select: { name: true, creatorId: true },
  });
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