/**
 * Seeds a weekly personal series whose third occurrence is today.
 * Usage: npx tsx e2e/fixtures/seed-calendar-series.ts
 */
import bcrypt from "bcryptjs";
import { addDays, format } from "date-fns";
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
    const username = `e2e_ser_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
        timeZone: "UTC",
      },
    });
    userId = user.id;

    const today = new Date();
    const origin = addDays(today, -14);
    const originDay = format(origin, "yyyy-MM-dd");
    const occurrenceDay = format(today, "yyyy-MM-dd");
    const event = await prisma.personalCalendarEvent.create({
      data: {
        userId: user.id,
        title: "E2E weekly series",
        description: "series",
        date: new Date(`${originDay}T12:00:00.000Z`),
        allDay: true,
        recurrenceCadence: "weekly",
      },
    });

    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });

    writeFixtureAuth("calendar-series", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        userId: user.id,
        recordId: event.id,
        eventId: `personal:${event.id}`,
        originDay,
        occurrenceDay,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.personalCalendarEvent.deleteMany({ where: { userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        clearFixtureAuth("calendar-series");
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
