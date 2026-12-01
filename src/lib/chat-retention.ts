import "server-only";
import { prisma } from "@/lib/db";
import {
  CHAT_RETENTION_OPTIONS,
  parseChatRetention,
  type ChatRetentionId,
} from "@/lib/chat-retention-options";

export { CHAT_RETENTION_OPTIONS, parseChatRetention, type ChatRetentionId };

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
