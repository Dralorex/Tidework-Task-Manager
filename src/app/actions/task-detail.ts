"use server";

import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { assertCanAccessFolder } from "@/lib/folder-access";
import { requireMembership } from "@/lib/permissions";
import {
  hiddenFolderTaskDetail,
  taskDetailAllowed,
} from "@/lib/task-detail-access";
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
      },
    });
    if (!task || task.deletedAt) return hiddenFolderTaskDetail();
    const membership = await requireMembership(task.workspaceId, user.id);
    const access = await assertCanAccessFolder({
      workspaceId: task.workspaceId,
      folderId: task.folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
    });
    if (!taskDetailAllowed(access.ok)) return hiddenFolderTaskDetail();

    const [checklistItems, activities, comments] = await Promise.all([
      prisma.taskChecklistItem.findMany({
        where: { taskId: task.id },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.taskActivity.findMany({
        where: { taskId: task.id },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, message: true, createdAt: true, type: true },
      }),
      prisma.taskComment.findMany({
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
      }),
    ]);

    return {
      ok: true as const,
      checklistItems,
      activities,
      canDiscuss: true,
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
