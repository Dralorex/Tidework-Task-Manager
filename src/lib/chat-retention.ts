import "server-only";
import { prisma } from "@/lib/db";

export const CHAT_RETENTION_OPTIONS = [
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "3m", label: "3 months", days: 92 },
  { id: "6m", label: "6 months", days: 183 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "manual", label: "Manual", days: null },
] as const;

export type ChatRetentionId = (typeof CHAT_RETENTION_OPTIONS)[number]["id"];

export function parseChatRetention(value: string): ChatRetentionId | null {
  return CHAT_RETENTION_OPTIONS.some((option) => option.id === value)
    ? (value as ChatRetentionId)
    : null;
}

function cutoffFor(id: ChatRetentionId, now = new Date()) {
  const option = CHAT_RETENTION_OPTIONS.find((row) => row.id === id);
  if (!option || option.days == null) return null;
  return new Date(now.getTime() - option.days * 24 * 60 * 60 * 1000);
}

export async function countRetentionMessages(workspaceId: string, retention: ChatRetentionId) {
  const cutoff = cutoffFor(retention);
  if (!cutoff) return 0;
  return prisma.message.count({
    where: {
      createdAt: { lt: cutoff },
      group: { workspaceId },
    },
  });
}

export async function purgeExpiredChatMessages() {
  const workspaces = await prisma.workspace.findMany({
    where: { chatRetention: { not: "manual" }, pendingDeleteAt: null },
    select: { id: true, chatRetention: true },
  });
  let deleted = 0;
  for (const workspace of workspaces) {
    const retention = parseChatRetention(workspace.chatRetention);
    if (!retention) continue;
    const cutoff = cutoffFor(retention);
    if (!cutoff) continue;
    const result = await prisma.message.deleteMany({
      where: {
        createdAt: { lt: cutoff },
        group: { workspaceId: workspace.id },
      },
    });
    deleted += result.count;
  }
  return deleted;
}
