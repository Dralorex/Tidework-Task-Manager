"use server";

import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { requireMembership } from "@/lib/permissions";

export async function listWorkspaceMembersAction(workspaceId: string) {
  const user = await requireUser();
  await requireMembership(workspaceId, user.id);
  const rows = await prisma.membership.findMany({
    where: { workspaceId },
    include: {
      user: { select: { username: true, nickname: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => ({
    userId: row.userId,
    role: row.role,
    username: row.user.username,
    nickname: row.user.nickname,
  }));
}
