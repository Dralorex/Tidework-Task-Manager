import "server-only";
import { prisma } from "@/lib/db";

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

export function undoExpiresAt(from = new Date()) {
  return new Date(from.getTime() + THREE_DAYS_MS);
}

export async function openUndoBatches(workspaceId: string) {
  return prisma.undoBatch.findMany({
    where: {
      workspaceId,
      undoneAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
}
