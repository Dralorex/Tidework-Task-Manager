import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";

/** Lightweight fingerprint so clients can refresh when inbox/chat/tasks/roles change. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const [latestNotif, unreadTotal, chatUnread, latestMessage, memberships] =
    await Promise.all([
      prisma.notification.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true },
      }),
      prisma.notification.count({
        where: {
          userId: user.id,
          read: false,
          type: { notIn: ["CHAT_MESSAGE", "DM_REQUEST"] },
        },
      }),
      prisma.notification.count({
        where: {
          userId: user.id,
          read: false,
          type: { in: ["CHAT_MESSAGE", "DM_REQUEST"] },
        },
      }),
      prisma.message.findFirst({
        where: { group: { members: { some: { userId: user.id } } } },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true },
      }),
      prisma.membership.findMany({
        where: { userId: user.id },
        select: { id: true, workspaceId: true, role: true, updatedAt: true },
      }),
    ]);

  const membershipStamp = memberships
    .map(
      (m) =>
        `${m.workspaceId}:${m.role}:${m.updatedAt?.toISOString() ?? ""}`,
    )
    .sort()
    .join(",");

  const visibleFolderIds = (
    await Promise.all(
      memberships.map(async (membership) => {
        const access = await loadMembershipFolderAccess({
          workspaceId: membership.workspaceId,
          membershipId: membership.id,
          membershipRole: membership.role,
        });
        return [...access.accessibleFolderIds];
      }),
    )
  ).flat();

  const latestTask =
    visibleFolderIds.length > 0
      ? await prisma.task.findFirst({
          where: { folderId: { in: visibleFolderIds } },
          orderBy: { updatedAt: "desc" },
          select: { id: true, updatedAt: true },
        })
      : null;

  const latestFolder =
    visibleFolderIds.length > 0
      ? await prisma.folder.findFirst({
          where: { id: { in: visibleFolderIds } },
          orderBy: { updatedAt: "desc" },
          select: { id: true, updatedAt: true },
        })
      : null;

  const stamp = [
    latestNotif?.id ?? "",
    latestNotif?.createdAt?.toISOString() ?? "",
    String(unreadTotal),
    String(chatUnread),
    latestMessage?.id ?? "",
    latestMessage?.createdAt?.toISOString() ?? "",
    latestTask?.id ?? "",
    latestTask?.updatedAt?.toISOString() ?? "",
    latestFolder?.id ?? "",
    latestFolder?.updatedAt?.toISOString() ?? "",
    membershipStamp,
  ].join("|");

  return NextResponse.json({
    ok: true,
    stamp,
    unreadTotal,
    chatUnread,
  });
}
