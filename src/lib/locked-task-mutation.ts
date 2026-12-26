import type { Role } from "@/generated/prisma/client";
import { assertFolderPermission } from "@/lib/folder-access";
import { canManagePeople } from "@/lib/permissions";

export async function lockedTaskMutationDenied(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
  status: string;
}): Promise<string | null> {
  if (opts.status !== "IN_REVIEW" && opts.status !== "DONE") return null;
  if (opts.membershipRole && canManagePeople(opts.membershipRole)) return null;
  const folder = await prismaFolderAlwaysAccessible(opts.folderId);
  if (opts.createdById === opts.userId && !folder) return null;
  const review = await assertFolderPermission({
    workspaceId: opts.workspaceId,
    folderId: opts.folderId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
    permission: "review",
  });
  if (review.ok) return null;
  return "You can’t edit this task while it is in review or done.";
}

async function prismaFolderAlwaysAccessible(folderId: string) {
  const { prisma } = await import("@/lib/db");
  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
    select: { alwaysAccessible: true },
  });
  return Boolean(folder?.alwaysAccessible);
}

export async function claimedPeerMutationDenied(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
  assigneeId: string | null;
  status: string;
}): Promise<string | null> {
  if (opts.status !== "CLAIMED") return null;
  if (opts.assigneeId === opts.userId) return null;
  const folder = await prismaFolderAlwaysAccessible(opts.folderId);
  if (opts.createdById === opts.userId && !folder) return null;
  if (opts.membershipRole && canManagePeople(opts.membershipRole)) return null;
  const review = await assertFolderPermission({
    workspaceId: opts.workspaceId,
    folderId: opts.folderId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
    permission: "review",
  });
  if (review.ok) return null;
  return "You can’t edit a claimed task you could not unclaim in this folder.";
}

export async function claimedPeerMoveDenied(opts: {
  workspaceId: string;
  membershipId: string;
  membershipRole?: Role | null;
  folderId: string;
  userId: string;
  createdById: string;
  assigneeId: string | null;
  status: string;
}): Promise<string | null> {
  if (opts.status !== "CLAIMED") return null;
  if (opts.assigneeId === opts.userId) return null;
  const folder = await prismaFolderAlwaysAccessible(opts.folderId);
  if (opts.createdById === opts.userId && !folder) return null;
  if (opts.membershipRole && canManagePeople(opts.membershipRole)) return null;
  const review = await assertFolderPermission({
    workspaceId: opts.workspaceId,
    folderId: opts.folderId,
    membershipId: opts.membershipId,
    membershipRole: opts.membershipRole,
    permission: "review",
  });
  if (review.ok) return null;
  return "You can’t move a claimed task you could not unclaim in this folder.";
}
