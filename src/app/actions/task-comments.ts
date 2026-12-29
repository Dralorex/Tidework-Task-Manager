"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { pushAlertInboxForUsers } from "@/lib/ably-server";
import { prisma } from "@/lib/db";
import {
  assertCanAccessFolder,
  assertFolderPermission,
} from "@/lib/folder-access";
import { parseMentions } from "@/lib/mentions";
import { canManagePeople, requireMembership } from "@/lib/permissions";
import { getStorageSnapshot } from "@/lib/storage-usage";
import { normalizeTaskComment } from "@/lib/task-discussion";
import { personLabel } from "@/lib/utils";
import type { ActionResult } from "@/app/actions/auth";

const MAX_COMMENT_CHARS = 4000;

async function requireCommentTask(taskId: string, userId: string) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, deletedAt: null },
    select: {
      id: true,
      workspaceId: true,
      folderId: true,
      name: true,
      createdById: true,
    },
  });
  if (!task) return { ok: false as const, error: "Task not found." };

  let membership;
  try {
    membership = await requireMembership(task.workspaceId, userId);
  } catch {
    return { ok: false as const, error: "Task not found." };
  }
  const access = await assertCanAccessFolder({
    workspaceId: task.workspaceId,
    folderId: task.folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (!access.ok) return { ok: false as const, error: "Task not found." };
  return { ok: true as const, task, membership };
}

async function folderAlwaysAccessible(folderId: string) {
  const { folderTreeAlwaysAccessible } = await import("@/lib/folder-access");
  return folderTreeAlwaysAccessible(folderId);
}

async function requireCommentWrite(taskId: string, userId: string) {
  const access = await requireCommentTask(taskId, userId);
  if (!access.ok) return access;
  if (canManagePeople(access.membership.role)) return access;
  const alwaysAccessible = await folderAlwaysAccessible(access.task.folderId);
  if (access.task.createdById === userId && !alwaysAccessible) return access;
  const claim = await assertFolderPermission({
    workspaceId: access.task.workspaceId,
    folderId: access.task.folderId,
    membershipId: access.membership.id,
    membershipRole: access.membership.role,
    permission: "claim",
  });
  if (!claim.ok) {
    return { ok: false as const, error: "You can’t comment on this task." };
  }
  return access;
}

async function notifyMentions(opts: {
  body: string;
  authorId: string;
  workspaceId: string;
  taskId: string;
  folderId: string;
  taskName: string;
  authorLabel: string;
  commentId: string;
}) {
  const mentions = parseMentions(opts.body);
  if (mentions.length === 0) return;

  const members = await prisma.membership.findMany({
    where: { workspaceId: opts.workspaceId },
    include: { user: { select: { id: true, username: true } } },
  });

  const mentioned = new Set<string>();
  for (const member of members) {
    if (member.userId === opts.authorId) continue;
    const hit = mentions.some((mention) => {
      if (mention.kind === "everyone") return true;
      if (mention.kind === "role") return member.role === mention.roleName;
      return member.user.username.toLowerCase() === mention.username;
    });
    if (!hit) continue;
    const access = await assertCanAccessFolder({
      workspaceId: opts.workspaceId,
      folderId: opts.folderId,
      membershipId: member.id,
      membershipRole: member.role,
    });
    if (access.ok) mentioned.add(member.userId);
  }

  if (mentioned.size === 0) return;
  const already = await prisma.notification.findMany({
    where: {
      userId: { in: [...mentioned] },
      type: "TASK_MENTION",
      meta: { contains: opts.commentId },
      createdAt: { gte: new Date(Date.now() - 2 * 60 * 1000) },
    },
    select: { userId: true },
  });
  const notified = new Set(already.map((row) => row.userId));
  const userIds = [...mentioned].filter((userId) => !notified.has(userId));
  if (userIds.length === 0) return;
  await prisma.notification.createMany({
    data: userIds.map((userId) => ({
      userId,
      type: "TASK_MENTION",
      title: "Mentioned in a task",
      body: `${opts.authorLabel} mentioned you on “${opts.taskName}”.`,
      meta: JSON.stringify({
        workspaceId: opts.workspaceId,
        taskId: opts.taskId,
        folderId: opts.folderId,
        commentId: opts.commentId,
      }),
    })),
  });
  await pushAlertInboxForUsers(userIds, {
    title: "Mentioned in a task",
    body: `${opts.authorLabel} mentioned you on “${opts.taskName}”.`,
    url: `/app/w/${opts.workspaceId}?folder=${opts.folderId}&task=${opts.taskId}`,
    tag: `task-comment-${opts.taskId}`,
  });
}

function touch(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
  revalidatePath("/app/notifications");
}

export async function postTaskCommentAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const taskId = String(formData.get("taskId") ?? "");
  const body = normalizeTaskComment(String(formData.get("body") ?? ""));
  if (!body) return { ok: false, error: "Write a comment first." };
  if (body.length > MAX_COMMENT_CHARS) {
    return { ok: false, error: "That comment is too long." };
  }

  const access = await requireCommentWrite(taskId, user.id);
  if (!access.ok) return access;

  const snap = await getStorageSnapshot(access.task.workspaceId);
  if (snap.taskBytes + Buffer.byteLength(body) > snap.taskAllowance) {
    return { ok: false, error: "Task storage is full. Free up some storage before adding comments." };
  }

  const comment = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const live = await tx.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { id: true, folderId: true, createdById: true, workspaceId: true },
    });
    if (!live) throw new Error("Task not found.");
    const member = await tx.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId: live.workspaceId, userId: user.id },
      },
    });
    if (!member) throw new Error("Task not found.");
    const { folderTreeAlwaysAccessible, loadMembershipFolderAccess, canFolderPermission } =
      await import("@/lib/folder-access");
    const alwaysAccessible = await folderTreeAlwaysAccessible(live.folderId, tx);
    if (
      !canManagePeople(member.role) &&
      !(live.createdById === user.id && !alwaysAccessible)
    ) {
      const accessNow = await loadMembershipFolderAccess({
        workspaceId: live.workspaceId,
        membershipId: member.id,
        membershipRole: member.role,
        db: tx,
      });
      if (
        !canFolderPermission(
          live.folderId,
          accessNow.byId,
          accessNow.userRoleIds,
          "claim",
          { membershipRole: member.role },
        )
      ) {
        throw new Error("You can’t comment on this task.");
      }
    }
    const existing = await tx.taskComment.findFirst({
      where: {
        taskId,
        authorId: user.id,
        body,
        deletedAt: null,
        createdAt: { gte: new Date(Date.now() - 2 * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
    });
    if (existing) return existing;
    return tx.taskComment.create({
      data: { taskId, authorId: user.id, body },
    });
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Task not found.";
    return { error: message };
  });
  if ("error" in comment) {
    return { ok: false, error: comment.error };
  }
  await prisma.taskCommentRead.upsert({
    where: { userId_taskId: { userId: user.id, taskId } },
    create: { userId: user.id, taskId, lastReadAt: new Date() },
    update: { lastReadAt: new Date() },
  });
  try {
    await notifyMentions({
      body,
      authorId: user.id,
      workspaceId: access.task.workspaceId,
      taskId,
      folderId: access.task.folderId,
      taskName: access.task.name,
      authorLabel: personLabel(user),
      commentId: comment.id,
    });
  } catch {
    // Comment is stored. Retrying the same body reuses the existing row.
  }
  touch(access.task.workspaceId);
  return { ok: true };
}

export async function editTaskCommentAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const commentId = String(formData.get("commentId") ?? "");
  const body = normalizeTaskComment(String(formData.get("body") ?? ""));
  if (!body) return { ok: false, error: "Write a comment first." };
  if (body.length > MAX_COMMENT_CHARS) {
    return { ok: false, error: "That comment is too long." };
  }

  const comment = await prisma.taskComment.findFirst({
    where: { id: commentId },
  });
  if (!comment) return { ok: false, error: "Task not found." };

  const access = await requireCommentWrite(comment.taskId, user.id);
  if (!access.ok) return access;
  if (comment.deletedAt) return { ok: false, error: "Task not found." };
  if (comment.authorId !== user.id) {
    return { ok: false, error: "You can only edit your own comments." };
  }

  const extra = Buffer.byteLength(body) - Buffer.byteLength(comment.body);
  if (extra > 0) {
    const snap = await getStorageSnapshot(access.task.workspaceId);
    if (snap.taskBytes + extra > snap.taskAllowance) {
      return { ok: false, error: "Task storage is full. Free up some storage before editing comments." };
    }
  }

  if (comment.body !== body) {
    const edited = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${comment.taskId} FOR UPDATE`;
      const live = await tx.task.findFirst({
        where: { id: comment.taskId, deletedAt: null },
        select: { id: true, folderId: true, createdById: true, workspaceId: true },
      });
      if (!live) return 0;
      const member = await tx.membership.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: live.workspaceId,
            userId: user.id,
          },
        },
      });
      if (!member) return 0;
      const { folderTreeAlwaysAccessible, loadMembershipFolderAccess, canFolderPermission } =
        await import("@/lib/folder-access");
      const alwaysAccessible = await folderTreeAlwaysAccessible(live.folderId, tx);
      if (
        !canManagePeople(member.role) &&
        !(live.createdById === user.id && !alwaysAccessible)
      ) {
        const accessNow = await loadMembershipFolderAccess({
          workspaceId: live.workspaceId,
          membershipId: member.id,
          membershipRole: member.role,
          db: tx,
        });
        if (
          !canFolderPermission(
            live.folderId,
            accessNow.byId,
            accessNow.userRoleIds,
            "claim",
            { membershipRole: member.role },
          )
        ) {
          return 0;
        }
      }
      return (
        await tx.taskComment.updateMany({
          where: { id: comment.id, deletedAt: null, body: comment.body },
          data: { body },
        })
      ).count;
    });
    if (edited !== 1) return { ok: false, error: "Task not found." };
  }
  try {
    await notifyMentions({
      body,
      authorId: user.id,
      workspaceId: access.task.workspaceId,
      taskId: comment.taskId,
      folderId: access.task.folderId,
      taskName: access.task.name,
      authorLabel: personLabel(user),
      commentId: comment.id,
    });
  } catch {
    // The comment is already saved. A retry must not write or notify again.
  }
  touch(access.task.workspaceId);
  return { ok: true };
}

export async function deleteTaskCommentAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const commentId = String(formData.get("commentId") ?? "");
  const comment = await prisma.taskComment.findFirst({
    where: { id: commentId },
  });
  if (!comment) return { ok: false, error: "Task not found." };

  const access = await requireCommentTask(comment.taskId, user.id);
  if (!access.ok) return access;
  if (comment.deletedAt) return { ok: false, error: "Task not found." };

  const canDeleteAny = canManagePeople(access.membership.role);
  if (comment.authorId !== user.id && !canDeleteAny) {
    return { ok: false, error: "You can only delete your own comments." };
  }
  if (comment.authorId === user.id && !canDeleteAny) {
    const write = await requireCommentWrite(comment.taskId, user.id);
    if (!write.ok) return write;
  }

  const deleted = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Task" WHERE id = ${comment.taskId} FOR UPDATE`;
    const live = await tx.task.findFirst({
      where: { id: comment.taskId, deletedAt: null },
      select: { id: true, folderId: true, createdById: true, workspaceId: true },
    });
    if (!live) return 0;
    const member = await tx.membership.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: live.workspaceId,
          userId: user.id,
        },
      },
    });
    if (!member) return 0;
    if (comment.authorId === user.id && !canManagePeople(member.role)) {
      const { folderTreeAlwaysAccessible, loadMembershipFolderAccess, canFolderPermission } =
        await import("@/lib/folder-access");
      const alwaysAccessible = await folderTreeAlwaysAccessible(live.folderId, tx);
      if (!(live.createdById === user.id && !alwaysAccessible)) {
        const accessNow = await loadMembershipFolderAccess({
          workspaceId: live.workspaceId,
          membershipId: member.id,
          membershipRole: member.role,
          db: tx,
        });
        if (
          !canFolderPermission(
            live.folderId,
            accessNow.byId,
            accessNow.userRoleIds,
            "claim",
            { membershipRole: member.role },
          )
        ) {
          return 0;
        }
      }
    } else if (comment.authorId !== user.id && !canManagePeople(member.role)) {
      return 0;
    }
    return (
      await tx.taskComment.updateMany({
        where: { id: comment.id, deletedAt: null },
        data: { deletedAt: new Date(), body: "" },
      })
    ).count;
  });
  if (deleted !== 1) return { ok: false, error: "Task not found." };
  touch(access.task.workspaceId);
  return { ok: true };
}

export async function markTaskDiscussionReadAction(taskId: string) {
  const user = await requireUser();
  const access = await requireCommentTask(taskId, user.id);
  if (!access.ok) return access;
  await prisma.taskCommentRead.upsert({
    where: { userId_taskId: { userId: user.id, taskId } },
    create: { userId: user.id, taskId, lastReadAt: new Date() },
    update: { lastReadAt: new Date() },
  });
  return { ok: true as const };
}
