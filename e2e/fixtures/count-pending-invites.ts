/**
 * Counts pending invites for a username in a workspace.
 * Usage: npx tsx e2e/fixtures/count-pending-invites.ts <workspaceId> <username>
 */
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const workspaceId = process.argv[2];
  const username = process.argv[3];
  if (!workspaceId || !username) {
    throw new Error("workspaceId and username required");
  }
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  try {
    const count = await prisma.invite.count({
      where: {
        workspaceId,
        targetUsername: username.trim().toLowerCase(),
        status: "PENDING",
      },
    });
    process.stdout.write(String(count));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
