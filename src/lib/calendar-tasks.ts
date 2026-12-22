import type { Role, TaskStatus } from "@/generated/prisma/client";
import { canViewArchived, type ArchiveFields } from "@/lib/archive";
import {
  taskInPersonalCalendarScope,
  taskVisibleOnCalendar,
} from "@/lib/calendar-task-display";
import { prisma } from "@/lib/db";
import {
  buildFolderVisibility,
  loadUserCustomRoleIds,
  toFolderAccessRow,
  type FolderAccessRow,
} from "@/lib/folder-access";
import { personLabel } from "@/lib/utils";

export {
  calendarTaskDayKey,
  calendarTaskHref,
  calendarTaskSourceLabel,
  canMoveCalendarTask,
  taskInPersonalCalendarScope,
  taskVisibleOnCalendar,
} from "@/lib/calendar-task-display";

export type CalendarTaskSource = {
  id: string;
  name: string;
  description: string;
  dueDate: Date;
  status: TaskStatus;
  workspaceId: string;
  folderId: string;
  assigneeId: string | null;
  workspaceName: string;
  folderName: string;
  assigneeLabel: string | null;
};

export async function loadCalendarTasks(opts: {
  userId: string;
  memberships: {
    id: string;
    workspaceId: string;
    role: Role;
    workspace: ArchiveFields;
  }[];
  workspaceIds: string[];
  scope?: "personal" | "workspace";
}): Promise<CalendarTaskSource[]> {
  const membershipByWorkspace = new Map(
    opts.memberships.map((membership) => [membership.workspaceId, membership]),
  );
  const workspaceIds = opts.workspaceIds.filter((workspaceId) => {
    const membership = membershipByWorkspace.get(workspaceId);
    return Boolean(
      membership &&
        canViewArchived(opts.userId, membership.role, membership.workspace),
    );
  });
  if (workspaceIds.length === 0) return [];

  const tasks = await prisma.task.findMany({
    where: {
      workspaceId: { in: workspaceIds },
      dueDate: { not: null },
      deletedAt: null,
    },
    include: {
      workspace: { select: { name: true } },
      folder: true,
      assignee: { select: { username: true, nickname: true } },
    },
    orderBy: { dueDate: "asc" },
  });

  const accessibleByWorkspace = new Map<string, Set<string>>();
  for (const workspaceId of workspaceIds) {
    const membership = membershipByWorkspace.get(workspaceId);
    if (!membership) continue;
    const [folders, userRoleIds] = await Promise.all([
      prisma.folder.findMany({
        where: { workspaceId },
        include: {
          requiredRoles: {
            select: {
              roleId: true,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: true,
              role: { select: { hideFolders: true } },
            },
          },
        },
      }),
      loadUserCustomRoleIds(membership.id),
    ]);
    const visibleFolders = folders.filter((folder) =>
      canViewArchived(opts.userId, membership.role, folder),
    );
    const rows: FolderAccessRow[] = visibleFolders.map((folder) =>
      toFolderAccessRow(folder),
    );
    const accessible = new Set(
      buildFolderVisibility(rows, userRoleIds, {
        membershipRole: membership.role,
      })
        .filter((folder) => folder.canAccess)
        .map((folder) => folder.id),
    );
    accessibleByWorkspace.set(workspaceId, accessible);
  }

  return tasks.flatMap((task) => {
    if (!task.dueDate) return [];
    const accessible = accessibleByWorkspace.get(task.workspaceId);
    if (
      !accessible ||
      !taskVisibleOnCalendar({
        folderId: task.folderId,
        accessibleFolderIds: accessible,
      })
    ) {
      return [];
    }
    if (
      opts.scope !== "workspace" &&
      !taskInPersonalCalendarScope({
        assigneeId: task.assigneeId,
        userId: opts.userId,
      })
    ) {
      return [];
    }
    return [
      {
        id: task.id,
        name: task.name,
        description: task.description,
        dueDate: task.dueDate,
        status: task.status,
        workspaceId: task.workspaceId,
        folderId: task.folderId,
        assigneeId: task.assigneeId,
        workspaceName: task.workspace.name,
        folderName: task.folder.name,
        assigneeLabel: task.assignee ? personLabel(task.assignee) : null,
      },
    ];
  });
}
