import { prisma } from "@/lib/db";
import { dateOnlyKey, parseDateOnly, utcStartOfDay } from "@/lib/calendar-date";
import { recordTaskActivity } from "@/lib/task-activity";
import type { Task } from "@/generated/prisma/client";

export type RecurrenceCadence = "daily" | "weekly" | "monthly";
export type SpawnMode = "complete" | "due" | "both";
export type NextAssigneeMode = "same" | "pool" | "clear";

function parseCsvInts(raw: string | null | undefined) {
  if (!raw) return [] as number[];
  return raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
}

export function nextDueDate(
  from: Date,
  cadence: RecurrenceCadence,
  weekDays: number[],
  monthDays: number[],
): Date {
  const baseKey = dateOnlyKey(from);
  const base = parseDateOnly(baseKey) ?? from;

  if (cadence === "daily") {
    const next = new Date(base);
    next.setUTCDate(next.getUTCDate() + 1);
    return parseDateOnly(dateOnlyKey(next)) ?? next;
  }

  if (cadence === "weekly") {
    const days = weekDays.length
      ? [...weekDays].sort((a, b) => a - b)
      : [base.getUTCDay()];
    for (let i = 1; i <= 14; i++) {
      const candidate = new Date(base);
      candidate.setUTCDate(candidate.getUTCDate() + i);
      if (days.includes(candidate.getUTCDay())) {
        return parseDateOnly(dateOnlyKey(candidate)) ?? candidate;
      }
    }
    const fallback = new Date(base);
    fallback.setUTCDate(fallback.getUTCDate() + 7);
    return parseDateOnly(dateOnlyKey(fallback)) ?? fallback;
  }

  const days = monthDays.length
    ? [...monthDays].sort((a, b) => a - b)
    : [base.getUTCDate()];
  for (let monthOffset = 0; monthOffset <= 14; monthOffset++) {
    const monthIndex = base.getUTCMonth() + monthOffset;
    const year = base.getUTCFullYear() + Math.floor(monthIndex / 12);
    const month = monthIndex % 12;
    for (const day of days) {
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      const clamped = Math.min(day, lastDay);
      const candidate = parseDateOnly(
        `${year}-${String(month + 1).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`,
      );
      if (candidate && candidate > base) return candidate;
    }
  }
  const fallback = new Date(base);
  fallback.setUTCMonth(fallback.getUTCMonth() + 1);
  return parseDateOnly(dateOnlyKey(fallback)) ?? fallback;
}

function resolveNextAssignee(
  task: Task,
  mode: NextAssigneeMode,
): string | null {
  if (mode === "same") return task.assigneeId;
  if (mode === "clear" || mode === "pool") return null;
  return null;
}

export async function spawnNextRecurringTask(
  taskId: string,
  reason: "complete" | "due",
) {
  const preview = await prisma.task.findUnique({ where: { id: taskId } });
  if (!preview) return null;
  const seriesId = preview.recurrenceSeriesId ?? preview.id;

  const spawned = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${seriesId}))`;
    await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const task = await tx.task.findUnique({ where: { id: taskId } });
    if (!task || task.deletedAt || !task.recurrenceCadence || !task.recurrenceSpawnMode) {
      return { task: null, created: false };
    }
    const mode = task.recurrenceSpawnMode as SpawnMode;
    if (mode !== "both" && mode !== reason) return { task: null, created: false };
    const cadence = task.recurrenceCadence as RecurrenceCadence;
    const weekDays = parseCsvInts(task.recurrenceWeekDays);
    const monthDays = parseCsvInts(task.recurrenceMonthDays);
    const nextAssigneeMode = (task.recurrenceNextAssignee ??
      "pool") as NextAssigneeMode;
    const from = task.dueDate ?? new Date();
    const dueDate = nextDueDate(from, cadence, weekDays, monthDays);
    const assigneeId = resolveNextAssignee(task, nextAssigneeMode);
    const existing = await tx.task.findFirst({
      where: {
        recurrenceSeriesId: seriesId,
        dueDate,
      },
    });
    if (existing) {
      if (existing.deletedAt || existing.status === "DONE") {
        return { task: null, created: false };
      }
      return { task: existing, created: false };
    }
    const created = await tx.task.create({
      data: {
        workspaceId: task.workspaceId,
        folderId: task.folderId,
        name: task.name,
        description: task.description,
        priority: task.priority,
        dueDate,
        status: "OPEN",
        assigneeId,
        createdById: task.createdById,
        recurrenceCadence: task.recurrenceCadence,
        recurrenceWeekDays: task.recurrenceWeekDays,
        recurrenceMonthDays: task.recurrenceMonthDays,
        recurrenceSpawnMode: task.recurrenceSpawnMode,
        recurrenceNextAssignee: task.recurrenceNextAssignee,
        recurrenceSeriesId: seriesId,
      },
    });
    return { task: created, created: true };
  });

  if (spawned.created && spawned.task) {
    await recordTaskActivity({
      taskId: spawned.task.id,
      actorId: null,
      type: "recurrence_spawned",
      message: `Next occurrence created (${reason})`,
    });
  }

  return spawned.task;
}

/** Create due-rollover instances for a workspace (idempotent). */
export async function syncDueRecurrences(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { archivedAt: true },
  });
  if (!workspace || workspace.archivedAt) return;

  const now = new Date();
  const dueTasks = await prisma.task.findMany({
    where: {
      workspaceId,
      recurrenceCadence: { not: null },
      recurrenceSpawnMode: { in: ["due", "both"] },
      dueDate: { lt: utcStartOfDay(dateOnlyKey(now)) },
      status: { in: ["OPEN", "CLAIMED", "IN_REVIEW"] },
      deletedAt: null,
      folder: { archivedAt: null },
    },
  });

  for (const task of dueTasks) {
    await spawnNextRecurringTask(task.id, "due");
  }
}
