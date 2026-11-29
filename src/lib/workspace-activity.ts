import { prisma } from "@/lib/db";

/** Stamp that someone changed tasks, folders, or members in this workspace. */
export async function markWorkspaceActivity(workspaceId: string) {
  if (!workspaceId) return;
  await prisma.workspace
    .update({
      where: { id: workspaceId },
      data: { lastActivityAt: new Date() },
    })
    .catch(() => null);
}

/** Stamp a visit, at most once a minute, so folder clicks do not write every time. */
export async function noteWorkspaceVisit(userId: string, workspaceId: string) {
  const row = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { lastVisitedAt: true },
  });
  if (!row) return;
  const now = Date.now();
  if (row.lastVisitedAt && now - row.lastVisitedAt.getTime() < 60_000) return;
  await prisma.membership
    .update({
      where: { workspaceId_userId: { workspaceId, userId } },
      data: { lastVisitedAt: new Date() },
    })
    .catch(() => null);
}
