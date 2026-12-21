"use server";

import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { requireMembership } from "@/lib/permissions";

export async function loadTaskDetailAction(taskId: string) {
  try {
    const user = await requireUser();
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        workspaceId: true,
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
    await requireMembership(task.workspaceId, user.id);
    return {
      ok: true as const,
      checklistItems: task.checklistItems,
      activities: task.activities,
    };
  } catch {
    return { ok: false as const, error: "Couldn’t load that task." };
  }
}
