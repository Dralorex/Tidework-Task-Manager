"use server";

import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { assertCanAccessFolder } from "@/lib/folder-access";
import { requireMembership } from "@/lib/permissions";
import { personLabel } from "@/lib/utils";

export async function loadTaskDetailAction(taskId: string) {
  try {
    const user = await requireUser();
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        workspaceId: true,
        folderId: true,
        deletedAt: true,
        checklistItems: { orderBy: { sortOrder: "asc" } },
        activities: {
          orderBy: { createdAt: "desc" },
          take: 20,
          select: { id: true, message: true, createdAt: true, type: true },
        },
      },
    });
    if (!task || task.deletedAt) return { ok: false as const, error: "Task not found." };
    const membership = await requireMembership(task.workspaceId, user.id);
    const access = await assertCanAccessFolder({
      workspaceId: task.workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
    });

    const comments = access.ok
      ? await prisma.taskComment.findMany({
          where: { taskId: task.id },
          orderBy: { createdAt: "asc" },
          take: 100,
          include: {
            author: {
              select: {
                username: true,
                nickname: true,
                deletedAt: true,
                deletedUsername: true,
              },
            },
          },
        })
      : [];

    return {
      ok: true as const,
      checklistItems: task.checklistItems,
      activities: task.activities,
      canDiscuss: access.ok,
      comments: comments.map((comment) => ({
        id: comment.id,
        body: comment.deletedAt ? "" : comment.body,
        deleted: Boolean(comment.deletedAt),
        authorId: comment.authorId,
        authorLabel: personLabel(comment.author),
        createdAt: comment.createdAt.toISOString(),
        edited: comment.updatedAt.getTime() - comment.createdAt.getTime() > 1000,
      })),
    };
  } catch {
    return { ok: false as const, error: "Couldn’t load that task." };
  }
}
