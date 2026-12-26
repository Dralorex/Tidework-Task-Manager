import type { Role, TaskStatus } from "@/generated/prisma/client";
import { canViewArchived, type ArchiveFields } from "@/lib/archive";
import {
  taskInPersonalCalendarScope,
  taskVisibleOnCalendar,
} from "@/lib/calendar-task-display";
import { canEditTask, canFolderPermission } from "@/lib/folder-permissions";
import { canManagePeople } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import { personLabel } from "@/lib/utils";

export {
  calendarTaskHref,
  calendarTaskSourceLabel,
  taskInPersonalCalendarScope,
  taskVisibleOnCalendar,
} from "@/lib/calendar-task-display";

export const CALENDAR_TASK_TAKE = 500;

export type CalendarTaskSource = {
  id: string;
  name: string;
  description: string;
  dueDate: Date;
  status: TaskStatus;
  workspaceId: string;
  folderId: string;
  assigneeId: string | null;
  createdById: string;
  canMove: boolean;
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

  const accessibleByWorkspace = new Map<string, Set<string>>();
  const accessByWorkspace = new Map<
    string,
    Awaited<ReturnType<typeof loadMembershipFolderAccess>>
  >();
  await Promise.all(
    workspaceIds.map(async (workspaceId) => {
      const membership = membershipByWorkspace.get(workspaceId);
      if (!membership) return;
      const access = await loadMembershipFolderAccess({
        workspaceId,
        membershipId: membership.id,
        membershipRole: membership.role,
      });
      accessByWorkspace.set(workspaceId, access);
      accessibleByWorkspace.set(workspaceId, access.accessibleFolderIds);
    }),
  );
  const accessibleFolderIds = [
    ...new Set(
      [...accessibleByWorkspace.values()].flatMap((ids) => [...ids]),
    ),
  ];
  if (accessibleFolderIds.length === 0) return [];

  const tasks = await prisma.task.findMany({
    where: {
      workspaceId: { in: workspaceIds },
      folderId: { in: accessibleFolderIds },
      dueDate: { not: null },
      deletedAt: null,
      ...(opts.scope !== "workspace" ? { assigneeId: opts.userId } : {}),
    },
    include: {
      workspace: { select: { name: true } },
      folder: true,
      assignee: { select: { username: true, nickname: true } },
    },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    take: CALENDAR_TASK_TAKE,
  });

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
        createdById: task.createdById,
        canMove: (() => {
          const access = accessByWorkspace.get(task.workspaceId);
          const membership = membershipByWorkspace.get(task.workspaceId);
          if (!access || !membership) return false;
          const privileged =
            canManagePeople(membership.role) || task.createdById === opts.userId;
          const canReview = canFolderPermission(
            task.folderId,
            access.byId,
            access.userRoleIds,
            "review",
            { membershipRole: membership.role },
          );
          if (task.status === "IN_REVIEW" || task.status === "DONE") {
            return privileged || canReview;
          }
          if (
            !canEditTask(task.folderId, access.byId, access.userRoleIds, {
              membershipRole: membership.role,
              userId: opts.userId,
              createdById: task.createdById,
            })
          ) {
            return false;
          }
          if (
            task.status === "CLAIMED" &&
            task.assigneeId !== opts.userId &&
            !privileged &&
            !canReview
          ) {
            return false;
          }
          return true;
        })(),
        workspaceName: task.workspace.name,
        folderName: task.folder.name,
        assigneeLabel: task.assignee ? personLabel(task.assignee) : null,
      },
    ];
  });
}
