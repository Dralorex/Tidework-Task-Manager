import "server-only";
import { prisma } from "@/lib/db";
import { syncWorkspaceSideChats } from "@/lib/side-chats";
import { workspaceGroupMemberDelta } from "@/lib/workspace-group-membership";

/** Keep every workspace group aligned with the current workspace roster. */
export async function syncWorkspaceGroupMembers(workspaceId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
    const memberships = await tx.membership.findMany({
      where: { workspaceId },
      select: { userId: true },
    });
    const groups = await tx.chatGroup.findMany({
      where: { workspaceId, isDirect: false, isSideChat: false },
      select: {
        id: true,
        members: { select: { id: true, userId: true } },
      },
    });
    const workspaceUserIds = memberships.map((row) => row.userId);

    for (const group of groups) {
      await tx.$executeRaw`SELECT id FROM "ChatGroup" WHERE id = ${group.id} FOR UPDATE`;
      const liveMembers = await tx.chatMember.findMany({
        where: { groupId: group.id },
        select: { userId: true },
      });
      const delta = workspaceGroupMemberDelta(
        workspaceUserIds,
        liveMembers.map((member) => member.userId),
      );
      if (delta.toAdd.length > 0) {
        await tx.chatMember.createMany({
          data: delta.toAdd.map((userId) => ({ groupId: group.id, userId })),
          skipDuplicates: true,
        });
      }
      if (delta.toRemove.length > 0) {
        await tx.chatMember.deleteMany({
          where: { groupId: group.id, userId: { in: delta.toRemove } },
        });
      }
    }
  });

  await syncWorkspaceSideChats(workspaceId);
}

export async function syncWorkspaceGroupsForUser(userId: string) {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    select: { workspaceId: true },
  });
  for (const membership of memberships) {
    await syncWorkspaceGroupMembers(membership.workspaceId);
  }
}
