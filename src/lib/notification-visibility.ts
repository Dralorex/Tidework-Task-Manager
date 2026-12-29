import "server-only";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import {
  notificationNeedsTaskCopyCheck,
  notificationShowsTaskCopy,
} from "@/lib/notification-task-copy";

function taskMeta(meta: string | null): { taskId?: string | null } {
  if (!meta) return {};
  try {
    return (JSON.parse(meta) ?? {}) as { taskId?: string | null };
  } catch {
    return {};
  }
}

/**
 * Which alerts may show their stored title and body to this user. Every screen
 * that prints a notification has to ask this first.
 */
export async function taskCopyVisibility(
  userId: string,
  rows: Array<{ id: string; type: string; meta: string | null }>,
) {
  const metas = rows.map((row) => taskMeta(row.meta));
  const taskIds = [
    ...new Set(
      metas.map((meta) => meta.taskId).filter((id): id is string => Boolean(id)),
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
    const task = meta.taskId ? (taskById.get(meta.taskId) ?? null) : null;
    const show = notificationNeedsTaskCopyCheck({
      type: row.type,
      taskId: meta.taskId,
      carriesTaskCopy: Object.prototype.hasOwnProperty.call(meta, "taskId"),
    })
      ? notificationShowsTaskCopy({
          taskId: meta.taskId,
          task,
          canSeeFolder: Boolean(
            task && accessibleByWorkspace.get(task.workspaceId)?.has(task.folderId),
          ),
        })
      : true;
    showTaskCopyByNotification.set(row.id, show);
  }
  return { showTaskCopyByNotification, taskById };
}
