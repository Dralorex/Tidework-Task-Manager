/**
 * Creates a normal member session for the push-key gate test.
 * Refuses unless E2E_ALLOW_TEST_DB=1 and the database looks local/test.
 * Session cookie is written to e2e/.auth, not stdout.
 */
import bcrypt from "bcryptjs";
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
    const username = `e2e_push_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash: await bcrypt.hash(randomFixturePassword(), 10),
        platformRole: "member",
      },
    });
    userId = user.id;

    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 1);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });

    writeFixtureAuth("push-member", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(JSON.stringify({ userId: user.id }));
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.user.deleteMany({ where: { id: userId } });
        clearFixtureAuth("push-member");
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
