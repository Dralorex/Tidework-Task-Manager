/**
 * Seeds a personal calendar event for Playwright.
 * Refuses unless E2E_ALLOW_TEST_DB=1 and the database looks local/test.
 * Session cookie is written to e2e/.auth, not stdout.
 * Usage: npx tsx e2e/fixtures/seed-calendar.ts
 */
import bcrypt from "bcryptjs";
import { addDays, format, startOfMonth } from "date-fns";
import { nanoid } from "nanoid";
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import {
  assertSafeE2eDatabase,
  clearFixtureAuth,
  randomFixturePassword,
  writeFixtureAuth,
} from "./guard";

const SESSION_COOKIE = "rowgon_session";

async function main() {
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(assertSafeE2eDatabase()),
  });
  let userId: string | undefined;
  let seeded = false;

  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
      },
    });
    userId = user.id;

    const monthStart = startOfMonth(new Date());
    const fromDay = format(addDays(monthStart, 3), "yyyy-MM-dd");
    const toDay = format(addDays(monthStart, 8), "yyyy-MM-dd");
    const fromDate = new Date(`${fromDay}T12:00:00`);

    const event = await prisma.personalCalendarEvent.create({
      data: {
        userId: user.id,
        title: "E2E drag me",
        description: "playwright",
        date: fromDate,
      },
    });

    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });

    writeFixtureAuth("calendar", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        username,
        userId: user.id,
        eventId: `personal:${event.id}`,
        recordId: event.id,
        fromDay,
        toDay,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.personalCalendarEvent.deleteMany({ where: { userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        clearFixtureAuth("calendar");
      }
    } finally {
      await prisma.$disconnect();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
