import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { taskStorageFullEmail } from "@/lib/email-templates";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { sendEmail } from "@/lib/mail";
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

async function pooledWorkspaceIds(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organizationId: true,
      organization: { select: { masterWorkspaceId: true } },
    },
  });
  if (!workspace?.organizationId) {
    return { ids: [workspaceId], planWorkspaceId: workspaceId, notifyWorkspaceId: workspaceId };
  }
  const siblings = await prisma.workspace.findMany({
    where: { organizationId: workspace.organizationId, pendingDeleteAt: null },
    select: { id: true },
  });
  const ids = siblings.map((row) => row.id);
  const masterId = workspace.organization?.masterWorkspaceId ?? workspaceId;
  return {
    ids: ids.length > 0 ? ids : [workspaceId],
    planWorkspaceId: masterId,
    notifyWorkspaceId: masterId,
  };
}

async function sumTaskBytes(workspaceIds: string[]) {
  const ids = Prisma.join(workspaceIds);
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
        WHERE "workspaceId" IN (${ids})
          AND "deletedAt" IS NULL
      ), 0)
      + COALESCE((
        SELECT SUM(octet_length(a."message"))
        FROM "TaskActivity" a
        JOIN "Task" t ON t.id = a."taskId"
        WHERE t."workspaceId" IN (${ids})
          AND t."deletedAt" IS NULL
      ), 0)
      + COALESCE((
        SELECT SUM(octet_length(c."label"))
        FROM "TaskChecklistItem" c
        JOIN "Task" t ON t.id = c."taskId"
        WHERE t."workspaceId" IN (${ids})
          AND t."deletedAt" IS NULL
      ), 0)
      + COALESCE((
        SELECT SUM(octet_length(c."body"))
        FROM "TaskComment" c
        JOIN "Task" t ON t.id = c."taskId"
        WHERE t."workspaceId" IN (${ids})
          AND t."deletedAt" IS NULL
          AND c."deletedAt" IS NULL
      ), 0)
    )::bigint AS bytes
  `;
  return Number(rows[0]?.bytes ?? 0);
}

async function sumChatBytes(workspaceIds: string[]) {
  const ids = Prisma.join(workspaceIds);
  const rows = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT COALESCE(SUM(octet_length(m."body")), 0)::bigint AS bytes
    FROM "Message" m
    JOIN "ChatGroup" g ON g.id = m."groupId"
    WHERE g."workspaceId" IN (${ids})
  `;
  return Number(rows[0]?.bytes ?? 0);
}

export async function getStorageSnapshot(
  workspaceId: string,
): Promise<StorageSnapshot> {
  const pool = await pooledWorkspaceIds(workspaceId);
  const ent = await getWorkspaceEntitlements(pool.planWorkspaceId);
  const [taskBytes, chatBytes] = await Promise.all([
    sumTaskBytes(pool.ids),
    sumChatBytes(pool.ids),
  ]);
  const snap = {
    plan: ent.plan,
    taskBytes,
    taskAllowance: taskHistoryAllowanceBytes(ent.plan, ent.seatQuantity),
    chatBytes,
    chatAllowance: chatAllowanceBytes(ent.plan),
  };
  if (snap.taskBytes <= snap.taskAllowance) {
    await prisma.workspace.updateMany({
      where: { id: pool.notifyWorkspaceId, taskStorageFullEmailedAt: { not: null } },
      data: { taskStorageFullEmailedAt: null },
    });
  }
  return snap;
}

async function emailTaskStorageFull(notifyWorkspaceId: string) {
  const claimed = await prisma.workspace.updateMany({
    where: { id: notifyWorkspaceId, taskStorageFullEmailedAt: null },
    data: { taskStorageFullEmailedAt: new Date() },
  });
  if (claimed.count !== 1) return;
  const workspace = await prisma.workspace.findUnique({
    where: { id: notifyWorkspaceId },
    select: {
      name: true,
      owner: { select: { email: true, emailBillingAlerts: true } },
    },
  });
  if (!workspace?.owner.email || !workspace.owner.emailBillingAlerts) return;
  const mail = taskStorageFullEmail({ workspaceName: workspace.name });
  await sendEmail({ to: workspace.owner.email, subject: mail.subject, html: mail.html, text: mail.text });
}

export async function assertCanCreateTask(workspaceId: string, extraBytes: number) {
  const pool = await pooledWorkspaceIds(workspaceId);
  const snap = await getStorageSnapshot(workspaceId);
  if (snap.taskBytes + extraBytes > snap.taskAllowance) {
    await emailTaskStorageFull(pool.notifyWorkspaceId);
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
