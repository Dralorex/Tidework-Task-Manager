import { pushAlertInboxForUsers } from "@/lib/ably-server";
import {
  DEADLINE_NOTIFY_DATE_MIN,
  daysUntilDue,
  duePressure,
} from "@/lib/urgency";
import { prisma } from "@/lib/db";
import { filterTasksByFolderView } from "@/lib/folder-access";
import { resolveUserTimeZone } from "@/lib/user-timezone";
import { zonedDayKey, zonedWallTimeToUtc } from "@/lib/calendar-date";

/**
 * Create DEADLINE_SOON notifications for the user's claimed tasks that are
 * overdue or approaching on the Date curve (Soon band+). Skips if one already
 * exists for that task today.
 */
export async function syncDeadlineNotifications(userId: string) {
  const now = new Date();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timeZone: true },
  });
  const timeZone = await resolveUserTimeZone(user?.timeZone);
  const startOfToday =
    zonedWallTimeToUtc(zonedDayKey(now, timeZone), "00:00", timeZone) ??
    new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const tasks = await filterTasksByFolderView(
    userId,
    await prisma.task.findMany({
      where: {
        assigneeId: userId,
        dueDate: { not: null },
        status: { in: ["CLAIMED", "IN_REVIEW", "OPEN"] },
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        dueDate: true,
        workspaceId: true,
        folderId: true,
      },
    }),
  );

  const urgent = tasks.filter(
    (t) =>
      t.dueDate &&
      duePressure(t.dueDate, now, timeZone) >= DEADLINE_NOTIFY_DATE_MIN,
  );
  if (urgent.length === 0) return;

  const existing = await prisma.notification.findMany({
    where: {
      userId,
      type: "DEADLINE_SOON",
      createdAt: { gte: startOfToday },
    },
    select: { meta: true },
  });

  const already = new Set(
    existing
      .map((n) => {
        try {
          return JSON.parse(n.meta ?? "{}").taskId as string | undefined;
        } catch {
          return undefined;
        }
      })
      .filter(Boolean),
  );

  const toCreate = urgent.filter((t) => !already.has(t.id));
  if (toCreate.length === 0) return;

  await prisma.notification.createMany({
    data: toCreate.map((task) => {
      const days = daysUntilDue(task.dueDate, now, timeZone);
      const when =
        days === null
          ? "due soon"
          : days < 0
            ? "overdue"
            : days === 0
              ? "due today"
              : days <= 2
                ? "due within 2 days"
                : "due soon";
      return {
        userId,
        type: "DEADLINE_SOON",
        title: "Deadline getting close",
        body: `“${task.name}” is ${when}.`,
        meta: JSON.stringify({
          taskId: task.id,
          workspaceId: task.workspaceId,
          folderId: task.folderId,
        }),
      };
    }),
  });

  const first = toCreate[0];
  const days = daysUntilDue(first.dueDate, now, timeZone);
  const when =
    days === null
      ? "due soon"
      : days < 0
        ? "overdue"
        : days === 0
          ? "due today"
          : days <= 2
            ? "due within 2 days"
            : "due soon";
  const more =
    toCreate.length > 1 ? ` (+${toCreate.length - 1} more)` : "";
  await pushAlertInboxForUsers([userId], {
    title: "Deadline getting close",
    body: `“${first.name}” is ${when}.${more}`,
    url: `/app/w/${first.workspaceId}?folder=${first.folderId}&task=${first.id}`,
    tag: `deadline-${userId}`,
  });
}

/** Hourly job: create today's deadline alerts even if that person has not opened the app. */
export async function syncAllDeadlineNotifications() {
  const tasks = await prisma.task.findMany({
    where: {
      dueDate: { not: null },
      assigneeId: { not: null },
      status: { in: ["CLAIMED", "IN_REVIEW", "OPEN"] },
      deletedAt: null,
    },
    select: { assigneeId: true, dueDate: true },
  });
  const userIds = new Set<string>();
  for (const task of tasks) {
    if (task.assigneeId && task.dueDate) userIds.add(task.assigneeId);
  }
  for (const userId of userIds) {
    await syncDeadlineNotifications(userId);
  }
  return { processed: userIds.size, detail: `${userIds.size} people checked` };
}
