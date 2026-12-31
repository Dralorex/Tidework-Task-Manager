import "server-only";
import type { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import { canDeleteTask } from "@/lib/folder-permissions";
import { canManagePeople } from "@/lib/permissions";
import { undoExpiresAt } from "@/lib/undo";

type HistoryRow = {
  id: string;
  taskId: string;
  actorId: string | null;
  type: string;
  message: string;
  createdAt: string;
};

type CompletedActor = {
  userId: string;
  membershipId: string;
  role: Role;
};

async function scopeFolderIds(workspaceId: string, folderId: string | null) {
  if (!folderId) return null;
  const folders = await prisma.folder.findMany({
    where: { workspaceId },
    select: { id: true, parentId: true },
  });
  if (!folders.some((folder) => folder.id === folderId)) return [];
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const list = children.get(folder.parentId) ?? [];
    list.push(folder.id);
    children.set(folder.parentId, list);
  }
  const ids: string[] = [];
  const walk = (id: string) => {
    ids.push(id);
    for (const child of children.get(id) ?? []) walk(child);
  };
  walk(folderId);
  return ids;
}

async function membershipStillMatches(actor: CompletedActor, workspaceId: string) {
  const membership = await prisma.membership.findUnique({
    where: { id: actor.membershipId },
    select: { userId: true, workspaceId: true, role: true },
  });
  return Boolean(
    membership &&
      membership.userId === actor.userId &&
      membership.workspaceId === workspaceId &&
      membership.role === actor.role,
  );
}

async function authorizedCompletedTasks(
  workspaceId: string,
  folderId: string | null,
  actor: CompletedActor,
) {
  if (!(await membershipStillMatches(actor, workspaceId))) return [];
  const folderIds = await scopeFolderIds(workspaceId, folderId);
  const tasks = await prisma.task.findMany({
    where: {
      workspaceId,
      status: "DONE",
      deletedAt: null,
      ...(folderIds ? { folderId: { in: folderIds } } : {}),
    },
    select: { id: true, folderId: true, createdById: true },
  });
  if (canManagePeople(actor.role)) return tasks;
  const access = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: actor.membershipId,
    membershipRole: actor.role,
  });
  return tasks.filter((task) =>
    canDeleteTask(task.folderId, access.byId, access.userRoleIds, {
      membershipRole: actor.role,
      userId: actor.userId,
      createdById: task.createdById,
    }),
  );
}

export async function countCompletedInScope(
  workspaceId: string,
  folderId: string | null,
  actor: CompletedActor,
) {
  const tasks = await authorizedCompletedTasks(workspaceId, folderId, actor);
  return tasks.length;
}

export async function deleteCompletedHistory(opts: {
  workspaceId: string;
  actorId: string;
  membershipId: string;
  role: Role;
  folderId?: string | null;
}) {
  const tasks = await authorizedCompletedTasks(
    opts.workspaceId,
    opts.folderId ?? null,
    {
      userId: opts.actorId,
      membershipId: opts.membershipId,
      role: opts.role,
    },
  );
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
  membershipId: string;
  role: Role;
  folderId?: string | null;
}) {
  const tasks = await authorizedCompletedTasks(
    opts.workspaceId,
    opts.folderId ?? null,
    {
      userId: opts.actorId,
      membershipId: opts.membershipId,
      role: opts.role,
    },
  );
  if (tasks.length === 0) {
    return { ok: false as const, error: "There are no completed tasks." };
  }
  const ids = tasks.map((task) => task.id);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${opts.membershipId} FOR UPDATE`;
    const live = await tx.membership.findUnique({
      where: { id: opts.membershipId },
      select: { userId: true, workspaceId: true, role: true },
    });
    if (
      !live ||
      live.userId !== opts.actorId ||
      live.workspaceId !== opts.workspaceId ||
      live.role !== opts.role
    ) {
      throw new Error("There are no completed tasks.");
    }
    await tx.undoBatch.create({
      data: {
        workspaceId: opts.workspaceId,
        actorId: opts.actorId,
        kind: "completed_tasks",
        label: `Completed tasks (${ids.length})`,
        payload: JSON.stringify({ taskIds: ids }),
        expiresAt: undoExpiresAt(now),
      },
    });
    await tx.task.updateMany({
      where: { id: { in: ids } },
      data: { deletedAt: now },
    });
    await tx.calendarEvent.deleteMany({ where: { taskId: { in: ids } } });
  });
  return {
    ok: true as const,
    message: `Deleted ${ids.length} completed tasks. You can undo this for 3 days.`,
  };
}

function parseUndoPayload<T>(payload: string): T | null {
  try {
    return JSON.parse(payload) as T;
  } catch {
    return null;
  }
}

export async function undoCompletedHistory(payload: string) {
  const rows = parseUndoPayload<HistoryRow[]>(payload);
  if (!rows || !Array.isArray(rows) || rows.length === 0) return;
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

export async function canUndoCompletedBatch(opts: {
  workspaceId: string;
  payload: string;
  kind: "completed_history" | "completed_tasks";
  actor: CompletedActor;
}) {
  const membership = await prisma.membership.findUnique({
    where: { id: opts.actor.membershipId },
    select: { id: true, role: true, userId: true, workspaceId: true },
  });
  if (
    !membership ||
    membership.userId !== opts.actor.userId ||
    membership.workspaceId !== opts.workspaceId
  ) {
    return false;
  }
  const actor = { ...opts.actor, role: membership.role };
  if (opts.kind === "completed_tasks") {
    const parsed = parseUndoPayload<{ taskIds?: string[] }>(opts.payload);
    if (!parsed) return false;
    const ids = parsed.taskIds ?? [];
    if (ids.length === 0) return false;
    const tasks = await prisma.task.findMany({
      where: { id: { in: ids }, workspaceId: opts.workspaceId },
      select: { id: true, folderId: true, createdById: true },
    });
    if (tasks.length !== ids.length) return false;
    if (canManagePeople(actor.role)) return true;
    const access = await loadMembershipFolderAccess({
      workspaceId: opts.workspaceId,
      membershipId: actor.membershipId,
      membershipRole: actor.role,
    });
    return tasks.every((task) =>
      canDeleteTask(task.folderId, access.byId, access.userRoleIds, {
        membershipRole: actor.role,
        userId: actor.userId,
        createdById: task.createdById,
      }),
    );
  }
  const rows = parseUndoPayload<HistoryRow[]>(opts.payload);
  if (!rows || !Array.isArray(rows)) return false;
  const taskIds = [...new Set(rows.map((row) => row.taskId))];
  if (taskIds.length === 0) return false;
  const tasks = await prisma.task.findMany({
    where: { id: { in: taskIds }, workspaceId: opts.workspaceId },
    select: { folderId: true, createdById: true },
  });
  if (tasks.length !== taskIds.length) return false;
  if (canManagePeople(actor.role)) return true;
  const access = await loadMembershipFolderAccess({
    workspaceId: opts.workspaceId,
    membershipId: actor.membershipId,
    membershipRole: actor.role,
  });
  return tasks.every((task) =>
    canDeleteTask(task.folderId, access.byId, access.userRoleIds, {
      membershipRole: actor.role,
      userId: actor.userId,
      createdById: task.createdById,
    }),
  );
}

export async function undoCompletedTasks(
  payload: string,
  opts: {
    workspaceId: string;
    actor: CompletedActor;
  },
) {
  if (!(await membershipStillMatches(opts.actor, opts.workspaceId))) {
    throw new Error("That undo is no longer available.");
  }
  const parsed = parseUndoPayload<{ taskIds?: string[] }>(payload);
  const ids = parsed?.taskIds ?? [];
  if (ids.length === 0) return;
  const tasks = await prisma.task.findMany({
    where: { id: { in: ids }, workspaceId: opts.workspaceId },
    select: { id: true, folderId: true, createdById: true },
  });
  if (tasks.length !== ids.length) {
    throw new Error("That undo is no longer available.");
  }
  if (!canManagePeople(opts.actor.role)) {
    const access = await loadMembershipFolderAccess({
      workspaceId: opts.workspaceId,
      membershipId: opts.actor.membershipId,
      membershipRole: opts.actor.role,
    });
    const allowed = tasks.every((task) =>
      canDeleteTask(task.folderId, access.byId, access.userRoleIds, {
        membershipRole: opts.actor.role,
        userId: opts.actor.userId,
        createdById: task.createdById,
      }),
    );
    if (!allowed) throw new Error("That undo is no longer available.");
  }
  await prisma.$transaction(async (tx) => {
    for (const id of ids) {
      await tx.task.updateMany({
        where: { id, workspaceId: opts.workspaceId, deletedAt: { not: null } },
        data: { deletedAt: null },
      });
    }
  });
}
