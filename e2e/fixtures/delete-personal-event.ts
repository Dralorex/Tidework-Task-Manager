/**
 * Deletes one personal calendar event for Playwright failure cases.
 * Usage: npx tsx e2e/fixtures/delete-personal-event.ts <recordId>
 */
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { assertSafeE2eDatabase } from "./guard";

async function main() {
  const recordId = process.argv[2];
  if (!recordId) throw new Error("recordId required");
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  try {
    await prisma.personalCalendarEvent.deleteMany({ where: { id: recordId } });
    process.stdout.write(JSON.stringify({ ok: true }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
