/**
 * Prints 1 or 0 for a member's mustSendApproval flag.
 * Usage: npx tsx e2e/fixtures/read-approval-flag.ts <workspaceId> <userId>
 */
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const workspaceId = process.argv[2];
  const userId = process.argv[3];
  if (!workspaceId || !userId) throw new Error("workspaceId and userId required");
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  try {
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { mustSendApproval: true },
    });
    process.stdout.write(membership.mustSendApproval ? "1" : "0");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
