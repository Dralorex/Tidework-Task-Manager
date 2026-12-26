/**
 * Counts live tasks with an exact name in a workspace.
 * Usage: npx tsx e2e/fixtures/count-named-tasks.ts <workspaceId> <name>
 */
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const workspaceId = process.argv[2];
  const name = process.argv[3];
  if (!workspaceId || !name) throw new Error("workspaceId and name required");
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  try {
    const count = await prisma.task.count({
      where: { workspaceId, name, deletedAt: null },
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
