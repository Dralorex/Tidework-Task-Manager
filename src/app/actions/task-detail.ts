"use server";

import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  assertCanAccessFolder,
  assertFolderPermission,
} from "@/lib/folder-access";
import { canManagePeople, requireMembership } from "@/lib/permissions";
import { hiddenFolderTaskDetail } from "@/lib/task-detail-access";
import {
  pageTaskCommentsNewestFirst,
  TASK_COMMENT_PAGE_SIZE,
} from "@/lib/task-discussion";
import { personLabel } from "@/lib/utils";

const commentAuthorSelect = {
  username: true,
  nickname: true,
  deletedAt: true,
  deletedUsername: true,
} as const;

function mapComment(comment: {
  id: string;
  body: string;
  deletedAt: Date | null;
  authorId: string;
  createdAt: Date;
  updatedAt: Date;
  author: {
    username: string;
    nickname: string | null;
    deletedAt: Date | null;
    deletedUsername: string | null;
  };
}) {
  return {
    id: comment.id,
    body: comment.deletedAt ? "" : comment.body,
    deleted: Boolean(comment.deletedAt),
    authorId: comment.authorId,
    authorLabel: personLabel(comment.author),
    createdAt: comment.createdAt.toISOString(),
    edited: comment.updatedAt.getTime() - comment.createdAt.getTime() > 1000,
  };
}

async function loadCommentPage(taskId: string, before?: { createdAt: Date; id: string }) {
  const rows = await prisma.taskComment.findMany({
    where: {
      taskId,
      ...(before
        ? {
            OR: [
              { createdAt: { lt: before.createdAt } },
              { createdAt: before.createdAt, id: { lt: before.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: TASK_COMMENT_PAGE_SIZE + 1,
    include: { author: { select: commentAuthorSelect } },
  });
  const paged = pageTaskCommentsNewestFirst(rows);
  const oldest = paged.page[paged.page.length - 1];
  return {
    comments: paged.page.map(mapComment),
    hasMoreComments: paged.hasMore,
    olderCursor: oldest
      ? { createdAt: oldest.createdAt.toISOString(), id: oldest.id }
      : null,
  };
}

async function requireVisibleTask(taskId: string) {
  const user = await requireUser();
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      workspaceId: true,
      folderId: true,
      createdById: true,
      deletedAt: true,
    },
  });
  if (!task || task.deletedAt) return { ok: false as const };
  const membership = await requireMembership(task.workspaceId, user.id);
  const access = await assertCanAccessFolder({
    workspaceId: task.workspaceId,
    folderId: task.folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (!access.ok) return { ok: false as const };
  const canClaim = await assertFolderPermission({
    workspaceId: task.workspaceId,
    folderId: task.folderId,
    membershipId: membership.id,
    membershipRole: membership.role,
    permission: "claim",
  });
  const folder = await prisma.folder.findUnique({
    where: { id: task.folderId },
    select: { alwaysAccessible: true },
  });
  const canDiscuss =
    canManagePeople(membership.role) ||
    (task.createdById === user.id && !folder?.alwaysAccessible) ||
    canClaim.ok;
  return { ok: true as const, task, membership, canDiscuss };
}

export async function loadTaskDetailAction(taskId: string) {
  try {
    const visible = await requireVisibleTask(taskId);
    if (!visible.ok) return hiddenFolderTaskDetail();
    const task = visible.task;

    const [checklistItems, activities, commentPage] = await Promise.all([
      prisma.taskChecklistItem.findMany({
        where: { taskId: task.id },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.taskActivity.findMany({
        where: { taskId: task.id },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, message: true, createdAt: true, type: true },
      }),
      loadCommentPage(task.id),
    ]);

    return {
      ok: true as const,
      checklistItems,
      activities,
      canDiscuss: visible.canDiscuss,
      comments: commentPage.comments,
      hasMoreComments: commentPage.hasMoreComments,
      olderCursor: commentPage.olderCursor,
    };
  } catch {
    return { ok: false as const, error: "Couldn’t load that task." };
  }
}

export async function loadOlderTaskCommentsAction(
  taskId: string,
  cursor: { createdAt: string; id: string },
) {
  try {
    const visible = await requireVisibleTask(taskId);
    if (!visible.ok) return hiddenFolderTaskDetail();
    const createdAt = new Date(cursor.createdAt);
    if (Number.isNaN(createdAt.getTime()) || !cursor.id) {
      return { ok: false as const, error: "Couldn’t load older comments." };
    }
    const commentPage = await loadCommentPage(visible.task.id, {
      createdAt,
      id: cursor.id,
    });
    return {
      ok: true as const,
      comments: commentPage.comments,
      hasMoreComments: commentPage.hasMoreComments,
      olderCursor: commentPage.olderCursor,
    };
  } catch {
    return { ok: false as const, error: "Couldn’t load older comments." };
  }
}
