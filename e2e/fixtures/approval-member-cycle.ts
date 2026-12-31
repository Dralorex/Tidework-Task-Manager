/**
 * Removes or re-adds a workspace member for the approval dirty-set test.
 * Usage: npx tsx e2e/fixtures/approval-member-cycle.ts <workspaceId> <userId> <remove|rejoin>
 */
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const workspaceId = process.argv[2];
  const userId = process.argv[3];
  const mode = process.argv[4];
  if (!workspaceId || !userId || (mode !== "remove" && mode !== "rejoin")) {
    throw new Error("workspaceId, userId, and remove|rejoin required");
  }
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  try {
    if (mode === "remove") {
      await prisma.membership.deleteMany({ where: { workspaceId, userId } });
    } else {
      await prisma.membership.create({
        data: {
          workspaceId,
          userId,
          role: "MEMBER",
          mustSendApproval: false,
        },
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
