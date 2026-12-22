/**
 * Deletes an e2e fixture user and rows they own.
 * Usage: npx tsx e2e/fixtures/cleanup-user.ts <userId>
 */
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../../src/generated/prisma/client";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const userId = process.argv[2];
  if (!userId) throw new Error("userId required");
  const prisma = new PrismaClient({
    adapter: new PrismaNeon({ connectionString: assertSafeE2eDatabase() }),
  });
  try {
    await prisma.personalCalendarEvent.deleteMany({ where: { userId } });
    await prisma.workspace.deleteMany({ where: { ownerId: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
