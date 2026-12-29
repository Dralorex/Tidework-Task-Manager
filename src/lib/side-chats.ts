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

export async function syncSideChatMembers(groupId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "ChatGroup" WHERE id = ${groupId} FOR UPDATE`;
    const group = await tx.chatGroup.findUnique({
      where: { id: groupId },
      include: {
        members: { select: { userId: true } },
        parentGroup: { include: { members: { select: { userId: true } } } },
      },
    });
    if (!group?.isSideChat || !group.workspaceId || !group.parentGroup) return;
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${group.workspaceId} FOR UPDATE`;
    if (group.parentGroupId) {
      await tx.$executeRaw`SELECT id FROM "ChatGroup" WHERE id = ${group.parentGroupId} FOR UPDATE`;
    }
    const parentIds = group.parentGroup.members.map((member) => member.userId);
    let allowed = new Set(parentIds);
    if (group.folderId) {
      const [folders, memberships] = await Promise.all([
        loadFolderAccessRows(group.workspaceId),
        tx.membership.findMany({
          where: { workspaceId: group.workspaceId, userId: { in: parentIds } },
          include: { customRoles: { select: { roleId: true } } },
        }),
      ]);
      const byId = new Map(folders.map((folder) => [folder.id, folder]));
      const membershipByUser = new Map(memberships.map((row) => [row.userId, row]));
      allowed = new Set();
      for (const userId of parentIds) {
        const membership = membershipByUser.get(userId);
        if (!membership) continue;
        const roleIds = new Set(membership.customRoles.map((role) => role.roleId));
        if (
          canAccessFolder(group.folderId, byId, roleIds, {
            membershipRole: membership.role as Role,
          })
        ) {
          allowed.add(userId);
        }
      }
    }
    const current = new Set(group.members.map((member) => member.userId));
    const toAdd = [...allowed].filter((userId) => !current.has(userId));
    const toRemove = [...current].filter((userId) => !allowed.has(userId));
    if (toAdd.length > 0) {
      await tx.chatMember.createMany({
        data: toAdd.map((userId) => ({ groupId, userId })),
        skipDuplicates: true,
      });
    }
    if (toRemove.length > 0) {
      await tx.chatMember.deleteMany({
        where: { groupId, userId: { in: toRemove } },
      });
    }
  });
}

export async function syncWorkspaceSideChats(workspaceId: string) {
  const chats = await prisma.chatGroup.findMany({
    where: { workspaceId, isSideChat: true },
    select: { id: true },
  });
  for (const chat of chats) {
    await syncSideChatMembers(chat.id);
  }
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
