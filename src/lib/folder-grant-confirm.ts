import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

type ConfirmDb = Prisma.TransactionClient | typeof prisma;
import {
  canFolderPermission,
  toFolderAccessRow,
  type FolderAccessRow,
  type FolderGrantFlags,
  type FolderPermission,
} from "@/lib/folder-permissions";
import { loadFolderAccessRows } from "@/lib/folder-access";

const PERMISSIONS: FolderPermission[] = ["view", "claim", "review", "admin"];
export const FOLDER_GRANT_CONFIRM_TTL_MS = 10 * 60 * 1000;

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

export type FolderGrantConfirmInput = {
  workspaceId: string;
  actorId: string;
  folderId: string;
  grants: Array<{ roleId: string } & FolderGrantFlags>;
  allOpen: boolean;
  alwaysAccessible: boolean;
  alwaysVisible: boolean;
  hideFromUnauthorized: boolean;
  losers: string[];
  message?: string;
  folderUpdatedAt?: number;
  roleId?: string;
  next?: FolderGrantFlags;
  expiresAt: number;
  nonce?: string;
};

function confirmPayload(input: FolderGrantConfirmInput) {
  const matrix = Boolean(input.roleId);
  return JSON.stringify({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    folderId: input.folderId,
    allOpen: input.allOpen,
    alwaysAccessible: input.alwaysAccessible,
    alwaysVisible: input.alwaysVisible,
    hideFromUnauthorized: input.hideFromUnauthorized,
    ...(matrix
      ? { roleId: input.roleId, next: input.next ?? null }
      : {
          grants: [...input.grants].sort((a, b) =>
            a.roleId.localeCompare(b.roleId),
          ),
          losers: [...input.losers].sort((a, b) => a.localeCompare(b)),
        }),
    folderUpdatedAt: input.folderUpdatedAt ?? 0,
    expiresAt: input.expiresAt,
    nonce: input.nonce ?? "",
  });
}

export function folderGrantConfirmIssuedAt(token: string) {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const issuedAt = Number(parts[1]);
  return Number.isFinite(issuedAt) ? issuedAt : null;
}

export function folderGrantConfirmKey(
  input: Omit<FolderGrantConfirmInput, "expiresAt"> & { expiresAt?: number },
  secret: string,
) {
  if (!secret) {
    throw new Error("Confirm token is missing its signing secret.");
  }
  const expiresAt = input.expiresAt ?? Date.now() + FOLDER_GRANT_CONFIRM_TTL_MS;
  const folderUpdatedAt = input.folderUpdatedAt ?? 0;
  const nonce = input.nonce ?? randomBytes(16).toString("hex");
  const payload = confirmPayload({ ...input, expiresAt, folderUpdatedAt, nonce });
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${expiresAt}.${folderUpdatedAt}.${nonce}.${signature}`;
}

export function folderGrantConfirmMatches(
  token: string,
  input: Omit<FolderGrantConfirmInput, "expiresAt">,
  secret: string,
) {
  if (!token || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 4) return false;
  const expiresAt = Number(parts[0]);
  const folderUpdatedAt = Number(parts[1]);
  const nonce = parts[2];
  const signature = parts[3];
  if (
    !Number.isFinite(expiresAt) ||
    expiresAt < Date.now() ||
    !Number.isFinite(folderUpdatedAt) ||
    !nonce ||
    !signature
  ) {
    return false;
  }
  const expected = folderGrantConfirmKey(
    { ...input, expiresAt, folderUpdatedAt, nonce },
    secret,
  );
  const left = Buffer.from(token);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function consumeFolderGrantConfirm(
  token: string,
  db: ConfirmDb = prisma,
) {
  const expiresAt = Number(token.split(".")[0]);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  try {
    await db.folderGrantConfirmUse.create({
      data: { token, expiresAt: new Date(expiresAt) },
    });
    return true;
  } catch {
    return false;
  }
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
  db?: ConfirmDb;
}): Promise<string[]> {
  const db = opts.db ?? prisma;
  const folders = await loadFolderAccessRows(opts.workspaceId, db);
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

  const members = await db.membership.findMany({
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
