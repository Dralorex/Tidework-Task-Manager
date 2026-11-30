import "server-only";
import { prisma } from "@/lib/db";
import { syncCalendarForTask } from "@/lib/calendar";
import { undoExpiresAt } from "@/lib/undo";

type HistoryRow = {
  id: string;
  taskId: string;
  actorId: string | null;
  type: string;
  message: string;
  createdAt: string;
};

export async function deleteCompletedHistory(opts: {
  workspaceId: string;
  actorId: string;
}) {
  const tasks = await prisma.task.findMany({
    where: { workspaceId: opts.workspaceId, status: "DONE", deletedAt: null },
    select: { id: true },
  });
  const taskIds = tasks.map((task) => task.id);
  if (taskIds.length === 0) {
    return { ok: false as const, error: "There are no completed tasks." };
  }
  const activities = await prisma.taskActivity.findMany({
    where: { taskId: { in: taskIds } },
  });
  if (activities.length === 0) {
    return { ok: false as const, error: "Those completed tasks have no history to delete." };
  }
  const payload: HistoryRow[] = activities.map((row) => ({
    id: row.id,
    taskId: row.taskId,
    actorId: row.actorId,
    type: row.type,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
  }));
  await prisma.$transaction([
    prisma.undoBatch.create({
      data: {
        workspaceId: opts.workspaceId,
        actorId: opts.actorId,
        kind: "completed_history",
        label: `Completed history (${activities.length})`,
        payload: JSON.stringify(payload),
        expiresAt: undoExpiresAt(),
      },
    }),
    prisma.taskActivity.deleteMany({ where: { id: { in: activities.map((row) => row.id) } } }),
  ]);
  return {
    ok: true as const,
    message: `Deleted history on ${taskIds.length} completed tasks. You can undo this for 3 days.`,
  };
}

export async function deleteCompletedTasks(opts: {
  workspaceId: string;
  actorId: string;
}) {
  const tasks = await prisma.task.findMany({
    where: { workspaceId: opts.workspaceId, status: "DONE", deletedAt: null },
    select: { id: true },
  });
  if (tasks.length === 0) {
    return { ok: false as const, error: "There are no completed tasks." };
  }
  const ids = tasks.map((task) => task.id);
  const now = new Date();
  await prisma.$transaction([
    prisma.undoBatch.create({
      data: {
        workspaceId: opts.workspaceId,
        actorId: opts.actorId,
        kind: "completed_tasks",
        label: `Completed tasks (${ids.length})`,
        payload: JSON.stringify({ taskIds: ids }),
        expiresAt: undoExpiresAt(now),
      },
    }),
    prisma.task.updateMany({
      where: { id: { in: ids } },
      data: { deletedAt: now },
    }),
    prisma.calendarEvent.deleteMany({ where: { taskId: { in: ids } } }),
  ]);
  return {
    ok: true as const,
    message: `Deleted ${ids.length} completed tasks. You can undo this for 3 days.`,
  };
}

export async function undoCompletedHistory(payload: string) {
  const rows = JSON.parse(payload) as HistoryRow[];
  if (!Array.isArray(rows) || rows.length === 0) return;
  await prisma.taskActivity.createMany({
    data: rows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      actorId: row.actorId,
      type: row.type,
      message: row.message,
      createdAt: new Date(row.createdAt),
    })),
    skipDuplicates: true,
  });
}

export async function undoCompletedTasks(payload: string) {
  const parsed = JSON.parse(payload) as { taskIds?: string[] };
  const ids = parsed.taskIds ?? [];
  if (ids.length === 0) return;
  await prisma.task.updateMany({
    where: { id: { in: ids } },
    data: { deletedAt: null },
  });
  await Promise.all(ids.map((id) => syncCalendarForTask(id)));
}
