"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  deleteCompletedHistory,
  deleteCompletedTasks,
  undoCompletedHistory,
  undoCompletedTasks,
} from "@/lib/completed-delete";
import {
  countRetentionMessages,
  parseChatRetention,
} from "@/lib/chat-retention";
import {
  nestWorkspaceIntoShell,
  scheduleWorkspaceDelete,
  splitTopLevelFolders,
  undoWorkspaceDelete,
  undoWorkspaceNest,
} from "@/lib/enterprise-workspaces";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canManagePeople, requireMembership } from "@/lib/permissions";
import { createSideChat } from "@/lib/side-chats";

export type RemainderResult =
  | { ok: true; message?: string }
  | { ok: false; error: string };

async function editor(workspaceId: string) {
  const user = await requireUser();
  try {
    const membership = await requireMembership(workspaceId, user.id);
    return { user, membership, error: null };
  } catch {
    return {
      user,
      membership: null,
      error: "Task not found.",
    };
  }
}

export async function deleteCompletedHistoryAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "").trim() || null;
  const gate = await editor(workspaceId);
  if (gate.error || !gate.membership) return { ok: false, error: gate.error ?? "Task not found." };
  const result = await deleteCompletedHistory({
    workspaceId,
    actorId: gate.user.id,
    membershipId: gate.membership.id,
    role: gate.membership.role,
    folderId,
  });
  revalidatePath(`/app/w/${workspaceId}`);
  return result;
}

export async function deleteCompletedTasksAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const folderId = String(formData.get("folderId") ?? "").trim() || null;
  const gate = await editor(workspaceId);
  if (gate.error || !gate.membership) return { ok: false, error: gate.error ?? "Task not found." };
  const result = await deleteCompletedTasks({
    workspaceId,
    actorId: gate.user.id,
    membershipId: gate.membership.id,
    role: gate.membership.role,
    folderId,
  });
  revalidatePath(`/app/w/${workspaceId}`);
  revalidatePath("/app/calendar");
  return result;
}

export async function undoBatchAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const id = String(formData.get("undoId") ?? "");
  const user = await requireUser();
  const batch = await prisma.undoBatch.findUnique({ where: { id } });
  if (!batch || batch.undoneAt || batch.expiresAt.getTime() <= Date.now()) {
    return { ok: false, error: "That undo is no longer available." };
  }
  let membership;
  try {
    membership = await requireMembership(batch.workspaceId, user.id);
  } catch {
    return { ok: false, error: "That undo is no longer available." };
  }
  if (
    !canManagePeople(membership.role) &&
    batch.actorId !== user.id
  ) {
    return { ok: false, error: "That undo is no longer available." };
  }
  if (batch.kind === "completed_history" || batch.kind === "completed_tasks") {
    const { canUndoCompletedBatch } = await import("@/lib/completed-delete");
    const allowed = await canUndoCompletedBatch({
      workspaceId: batch.workspaceId,
      payload: batch.payload,
      kind: batch.kind,
      actor: {
        userId: user.id,
        membershipId: membership.id,
        role: membership.role,
      },
    });
    if (!allowed) {
      return { ok: false, error: "That undo is no longer available." };
    }
  }
  const freshMembership = await prisma.membership.findUnique({
    where: { id: membership.id },
    select: { role: true, userId: true, workspaceId: true },
  });
  if (
    !freshMembership ||
    freshMembership.userId !== user.id ||
    freshMembership.workspaceId !== batch.workspaceId
  ) {
    return { ok: false, error: "That undo is no longer available." };
  }
  if (batch.kind === "completed_history" || batch.kind === "completed_tasks") {
    const { canUndoCompletedBatch } = await import("@/lib/completed-delete");
    const stillAllowed = await canUndoCompletedBatch({
      workspaceId: batch.workspaceId,
      payload: batch.payload,
      kind: batch.kind,
      actor: {
        userId: user.id,
        membershipId: membership.id,
        role: freshMembership.role,
      },
    });
    if (!stillAllowed) {
      return { ok: false, error: "That undo is no longer available." };
    }
  }
  const claimed = await prisma.undoBatch.updateMany({
    where: { id: batch.id, undoneAt: null, expiresAt: { gt: new Date() } },
    data: { undoneAt: new Date() },
  });
  if (claimed.count !== 1) {
    return { ok: false, error: "That undo is no longer available." };
  }
  try {
    if (batch.kind === "completed_history") await undoCompletedHistory(batch.payload);
    else if (batch.kind === "completed_tasks") {
      await undoCompletedTasks(batch.payload, {
        workspaceId: batch.workspaceId,
        actor: {
          userId: user.id,
          membershipId: membership.id,
          role: freshMembership.role,
        },
      });
    }
    else if (batch.kind === "workspace_nest") await undoWorkspaceNest(batch.payload);
    else if (batch.kind === "workspace_delete") {
      if (!canManagePeople(freshMembership.role)) {
        throw new Error("That undo is no longer available.");
      }
      await undoWorkspaceDelete(batch.payload);
    } else {
      throw new Error("That undo is no longer available.");
    }
  } catch {
    await prisma.undoBatch.updateMany({
      where: { id: batch.id, undoneAt: { not: null } },
      data: { undoneAt: null },
    });
    return { ok: false, error: "That undo is no longer available." };
  }
  revalidatePath(`/app/w/${batch.workspaceId}`);
  revalidatePath("/app");
  return { ok: true, message: `Undid “${batch.label}”.` };
}

export async function splitFoldersAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const user = await requireUser();
  const membership = await requireMembership(workspaceId, user.id);
  if (membership.role !== "OWNER") {
    return { ok: false, error: "Only the owner can split folders into workspaces." };
  }
  const billing = await prisma.workspaceBilling.findUnique({ where: { workspaceId } });
  if (billing?.plan !== "ENTERPRISE") {
    return { ok: false, error: "Folder split is part of Enterprise." };
  }
  const folderIds = formData.getAll("folderId").map(String);
  const result = await splitTopLevelFolders({ workspaceId, folderIds, actorId: user.id });
  revalidatePath("/app");
  revalidatePath(`/app/w/${workspaceId}`);
  return result.ok ? { ok: true, message: result.message } : result;
}

export async function nestWorkspaceAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const shellId = String(formData.get("shellId") ?? "");
  const sourceId = String(formData.get("sourceId") ?? "");
  const user = await requireUser();
  const membership = await requireMembership(shellId, user.id);
  if (membership.role !== "OWNER") {
    return { ok: false, error: "Only the owner can combine workspaces." };
  }
  const result = await nestWorkspaceIntoShell({ shellId, sourceId, actorId: user.id });
  revalidatePath("/app");
  return result;
}

export async function deleteWorkspaceByNameAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const typedName = String(formData.get("typedName") ?? "");
  const user = await requireUser();
  const membership = await requireMembership(workspaceId, user.id);
  if (membership.role !== "OWNER") {
    return { ok: false, error: "Only the owner can delete a workspace." };
  }
  const result = await scheduleWorkspaceDelete({
    workspaceId,
    typedName,
    actorId: user.id,
  });
  revalidatePath("/app");
  return result;
}

export async function createSideChatAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const parentGroupId = String(formData.get("parentGroupId") ?? "");
  const name = String(formData.get("name") ?? "");
  const folderId = String(formData.get("folderId") ?? "").trim() || null;
  const user = await requireUser();
  const parent = await prisma.chatGroup.findUnique({
    where: { id: parentGroupId },
    select: { workspaceId: true },
  });
  if (!parent?.workspaceId) {
    return { ok: false, error: "Side chats belong inside a workspace group chat." };
  }
  const membership = await requireMembership(parent.workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins and owners can add a side chat." };
  }
  const result = await createSideChat({
    parentGroupId,
    actorId: user.id,
    name,
    folderId,
  });
  if (!result.ok) return result;
  revalidatePath("/app/chat");
  redirect(`/app/chat?tab=workspace-groups&group=${result.groupId}`);
}

export async function previewRetentionAction(input: {
  workspaceId: string;
  retention: string;
}) {
  const user = await requireUser();
  const membership = await requireMembership(input.workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false as const, error: "Only admins and owners can change chat retention." };
  }
  const retention = parseChatRetention(input.retention);
  if (!retention) return { ok: false as const, error: "Pick a retention time." };
  const count = await countRetentionMessages(input.workspaceId, retention);
  return { ok: true as const, count };
}

export async function saveRetentionAction(
  _prev: RemainderResult | null,
  formData: FormData,
): Promise<RemainderResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const retention = parseChatRetention(String(formData.get("retention") ?? ""));
  const user = await requireUser();
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only admins and owners can change chat retention." };
  }
  if (!retention) return { ok: false, error: "Pick a retention time." };
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { chatRetention: retention },
  });
  revalidatePath(`/app/w/${workspaceId}`);
  const count = await countRetentionMessages(workspaceId, retention);
  return {
    ok: true,
    message:
      retention === "manual"
        ? "Chat is kept until someone deletes it."
        : `Retention saved. ${count} messages, including side chats, are already older than that and will be removed on the next daily sweep. This cannot be undone.`,
  };
}
