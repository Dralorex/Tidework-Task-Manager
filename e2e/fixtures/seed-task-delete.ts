/**
 * Seeds an owner, workspace, and folder for the task-delete Playwright test.
 * Refuses unless E2E_ALLOW_TEST_DB=1 and the database looks local/test.
 * Session cookie is written to e2e/.auth, not stdout.
 * Usage: npx tsx e2e/fixtures/seed-task-delete.ts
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
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_del_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    userId = user.id;

    const workspace = await prisma.workspace.create({
      data: {
        name: `Delete E2E ${nanoid(4)}`,
        ownerId: user.id,
        memberships: { create: { userId: user.id, role: "OWNER" } },
      },
    });

    const folder = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        name: "Delete folder",
      },
    });

    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });

    writeFixtureAuth("task-delete", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        username,
        userId: user.id,
        workspaceId: workspace.id,
        folderId: folder.id,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.workspace.deleteMany({ where: { ownerId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        clearFixtureAuth("task-delete");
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
