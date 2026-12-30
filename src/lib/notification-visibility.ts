import "server-only";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import {
  isKnownAlertType,
  notificationNeedsTaskCopyCheck,
  notificationShowsTaskCopy,
} from "@/lib/notification-task-copy";
import { readNotifMeta } from "@/lib/notification-meta";

/**
 * Which alerts may show their stored title and body to this user. Every screen
 * that prints a notification has to ask this first.
 */
export async function taskCopyVisibility(
  userId: string,
  rows: Array<{ id: string; type: string; meta: string | null }>,
) {
  const metas = rows.map((row) => readNotifMeta(row.meta));
  const taskIds = [
    ...new Set(
      metas.map((meta) => meta.fields.taskId).filter((id): id is string => Boolean(id)),
    ),
  ];
  const tasks =
    taskIds.length === 0
      ? []
      : await prisma.task.findMany({
          where: { id: { in: taskIds } },
          select: { id: true, workspaceId: true, folderId: true, deletedAt: true },
        });
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const workspaceIds = [...new Set(tasks.map((task) => task.workspaceId))];
  const memberships =
    workspaceIds.length === 0
      ? []
      : await prisma.membership.findMany({
          where: { userId, workspaceId: { in: workspaceIds } },
          select: { id: true, workspaceId: true, role: true },
        });
  const accessibleByWorkspace = new Map<string, Set<string>>();
  await Promise.all(
    memberships.map(async (membership) => {
      const access = await loadMembershipFolderAccess({
        workspaceId: membership.workspaceId,
        membershipId: membership.id,
        membershipRole: membership.role,
      });
      accessibleByWorkspace.set(membership.workspaceId, access.accessibleFolderIds);
    }),
  );
  const showTaskCopyByNotification = new Map<string, boolean>();
  for (const [index, row] of rows.entries()) {
    const meta = metas[index]!;
    const { taskId } = meta.fields;
    const task = taskId ? (taskById.get(taskId) ?? null) : null;
    let show = !meta.malformed && isKnownAlertType(row.type);
    if (
      show &&
      notificationNeedsTaskCopyCheck({
        type: row.type,
        taskId,
        carriesTaskCopy: meta.hasTaskKey,
      })
    ) {
      show = notificationShowsTaskCopy({
        taskId,
        task,
        canSeeFolder: Boolean(
          task && accessibleByWorkspace.get(task.workspaceId)?.has(task.folderId),
        ),
      });
    }
    showTaskCopyByNotification.set(row.id, show);
  }
  return { showTaskCopyByNotification, taskById };
}
