import "server-only";
import { prisma } from "@/lib/db";
import {
  canAccessFolder,
  loadFolderAccessRows,
  loadUserCustomRoleIds,
} from "@/lib/folder-access";
import type { Role } from "@/generated/prisma/client";

export async function createSideChat(opts: {
  parentGroupId: string;
  actorId: string;
  name: string;
  folderId: string | null;
}) {
  const name = opts.name.trim();
  if (!name) return { ok: false as const, error: "Side chat needs a name." };
  const parent = await prisma.chatGroup.findUnique({
    where: { id: opts.parentGroupId },
    include: { members: true },
  });
  if (!parent || !parent.workspaceId || parent.isDirect || parent.isSideChat) {
    return { ok: false as const, error: "Side chats belong inside a workspace group chat." };
  }
  const memberships = await prisma.membership.findMany({
    where: { workspaceId: parent.workspaceId },
    include: { customRoles: { select: { roleId: true } } },
  });
  const membershipByUser = new Map(memberships.map((row) => [row.userId, row]));
  let allowed = new Set(parent.members.map((member) => member.userId));
  if (opts.folderId) {
    const folders = await loadFolderAccessRows(parent.workspaceId);
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    if (!byId.has(opts.folderId)) {
      return { ok: false as const, error: "That folder is not in this workspace." };
    }
    const next = new Set<string>();
    for (const userId of allowed) {
      const membership = membershipByUser.get(userId);
      if (!membership) continue;
      const roleIds = new Set(membership.customRoles.map((role) => role.roleId));
      if (
        canAccessFolder(opts.folderId, byId, roleIds, {
          membershipRole: membership.role as Role,
        })
      ) {
        next.add(userId);
      }
    }
    allowed = next;
  }
  allowed.add(opts.actorId);
  const created = await prisma.chatGroup.create({
    data: {
      workspaceId: parent.workspaceId,
      name,
      isDirect: false,
      isSideChat: true,
      parentGroupId: parent.id,
      folderId: opts.folderId,
      createdById: opts.actorId,
      members: {
        create: [...allowed].map((userId) => ({ userId })),
      },
    },
  });
  return { ok: true as const, groupId: created.id };
}

export async function userCanSeeSideChat(opts: {
  groupId: string;
  userId: string;
}) {
  const group = await prisma.chatGroup.findUnique({
    where: { id: opts.groupId },
    select: { isSideChat: true, folderId: true, workspaceId: true },
  });
  if (!group?.isSideChat || !group.folderId || !group.workspaceId) return true;
  const membership = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId: group.workspaceId, userId: opts.userId } },
  });
  if (!membership) return false;
  const [folders, roleIds] = await Promise.all([
    loadFolderAccessRows(group.workspaceId),
    loadUserCustomRoleIds(membership.id),
  ]);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  return canAccessFolder(group.folderId, byId, roleIds, {
    membershipRole: membership.role,
  });
}
