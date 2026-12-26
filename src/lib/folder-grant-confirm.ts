import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import {
  canFolderPermission,
  toFolderAccessRow,
  type FolderAccessRow,
  type FolderGrantFlags,
  type FolderPermission,
} from "@/lib/folder-permissions";
import { loadFolderAccessRows } from "@/lib/folder-access";

const PERMISSIONS: FolderPermission[] = ["view", "claim", "review", "admin"];

function descendantIds(folderId: string, folders: FolderAccessRow[]) {
  const ids = new Set<string>([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function folderGrantConfirmKey(input: {
  folderId: string;
  grants: Array<{ roleId: string } & FolderGrantFlags>;
  allOpen: boolean;
  alwaysAccessible: boolean;
  hideFromUnauthorized: boolean;
  losers: string[];
  message?: string;
}) {
  const payload = JSON.stringify({
    folderId: input.folderId,
    allOpen: input.allOpen,
    alwaysAccessible: input.alwaysAccessible,
    hideFromUnauthorized: input.hideFromUnauthorized,
    grants: [...input.grants].sort((a, b) => a.roleId.localeCompare(b.roleId)),
    losers: [...input.losers].sort((a, b) => a.localeCompare(b)),
    message: input.message ?? "",
  });
  return createHash("sha256").update(payload).digest("hex");
}

export async function folderGrantMemberLosers(opts: {
  workspaceId: string;
  folderId: string;
  next: {
    hideFromUnauthorized: boolean;
    alwaysAccessible: boolean;
    alwaysVisible: boolean;
    grants: Array<{ roleId: string } & FolderGrantFlags>;
  };
}): Promise<string[]> {
  const folders = await loadFolderAccessRows(opts.workspaceId);
  const current = folders.find((folder) => folder.id === opts.folderId);
  if (!current) return [];
  const planned = toFolderAccessRow({
    ...current,
    hideFromUnauthorized: opts.next.hideFromUnauthorized,
    alwaysAccessible: opts.next.alwaysAccessible,
    alwaysVisible: opts.next.alwaysVisible,
    requiredRoles: opts.next.grants.map((grant) => ({
      ...grant,
      role: { hideFolders: false },
    })),
  });
  const afterFolders = folders.map((folder) =>
    folder.id === opts.folderId ? planned : folder,
  );
  const beforeById = new Map(folders.map((folder) => [folder.id, folder]));
  const afterById = new Map(afterFolders.map((folder) => [folder.id, folder]));
  const affected = descendantIds(opts.folderId, folders);

  const members = await prisma.membership.findMany({
    where: {
      workspaceId: opts.workspaceId,
      role: { in: ["EDITOR", "MEMBER"] },
      user: { deletedAt: null },
    },
    select: {
      role: true,
      user: { select: { username: true } },
      customRoles: { select: { roleId: true } },
    },
  });

  const losers: string[] = [];
  for (const member of members) {
    const roleIds = new Set(member.customRoles.map((row) => row.roleId));
    const lost = new Set<string>();
    for (const folderId of affected) {
      for (const permission of PERMISSIONS) {
        const before = canFolderPermission(
          folderId,
          beforeById,
          roleIds,
          permission,
          { membershipRole: member.role },
        );
        const after = canFolderPermission(
          folderId,
          afterById,
          roleIds,
          permission,
          { membershipRole: member.role },
        );
        if (before && !after) lost.add(permission);
      }
    }
    if (lost.size > 0) {
      losers.push(`${member.user.username} (${[...lost].join(", ")})`);
    }
  }
  return losers.sort((a, b) => a.localeCompare(b));
}
