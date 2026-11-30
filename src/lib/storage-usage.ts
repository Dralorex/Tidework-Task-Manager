import "server-only";
import { prisma } from "@/lib/db";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import {
  chatAllowanceBytes,
  taskHistoryAllowanceBytes,
  type PlanId,
} from "@/lib/plans";

export type StorageSnapshot = {
  plan: PlanId;
  taskBytes: number;
  taskAllowance: number;
  chatBytes: number;
  chatAllowance: number;
};

async function sumTaskBytes(workspaceId: string) {
  const rows = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT (
      COALESCE((
        SELECT SUM(
          octet_length("name")
          + octet_length("description")
          + octet_length(COALESCE("completionComment", ''))
          + octet_length(COALESCE("lastSendBackReason", ''))
          + octet_length(COALESCE("lastUnclaimReason", ''))
          + octet_length(COALESCE("lastUnclaimWorkNote", ''))
        )
        FROM "Task"
        WHERE "workspaceId" = ${workspaceId}
      ), 0)
      + COALESCE((
        SELECT SUM(octet_length(a."message"))
        FROM "TaskActivity" a
        JOIN "Task" t ON t.id = a."taskId"
        WHERE t."workspaceId" = ${workspaceId}
      ), 0)
      + COALESCE((
        SELECT SUM(octet_length(c."label"))
        FROM "TaskChecklistItem" c
        JOIN "Task" t ON t.id = c."taskId"
        WHERE t."workspaceId" = ${workspaceId}
      ), 0)
    )::bigint AS bytes
  `;
  return Number(rows[0]?.bytes ?? 0);
}

async function sumChatBytes(workspaceId: string) {
  const rows = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT COALESCE(SUM(octet_length(m."body")), 0)::bigint AS bytes
    FROM "Message" m
    JOIN "ChatGroup" g ON g.id = m."groupId"
    WHERE g."workspaceId" = ${workspaceId}
  `;
  return Number(rows[0]?.bytes ?? 0);
}

export async function getStorageSnapshot(
  workspaceId: string,
): Promise<StorageSnapshot> {
  const ent = await getWorkspaceEntitlements(workspaceId);
  const [taskBytes, chatBytes] = await Promise.all([
    sumTaskBytes(workspaceId),
    sumChatBytes(workspaceId),
  ]);
  return {
    plan: ent.plan,
    taskBytes,
    taskAllowance: taskHistoryAllowanceBytes(ent.plan, ent.seatQuantity),
    chatBytes,
    chatAllowance: chatAllowanceBytes(ent.plan),
  };
}

export async function assertCanCreateTask(workspaceId: string, extraBytes: number) {
  const snap = await getStorageSnapshot(workspaceId);
  if (snap.taskBytes + extraBytes > snap.taskAllowance) {
    return "Task storage is full. Free up some storage if you want to create more tasks.";
  }
  return null;
}

export async function assertCanSendWorkspaceMessage(
  workspaceId: string,
  extraBytes: number,
) {
  const snap = await getStorageSnapshot(workspaceId);
  if (snap.chatBytes + extraBytes > snap.chatAllowance) {
    return "Workspace chat storage is full. Older messages need to be removed before new ones can be sent.";
  }
  return null;
}
