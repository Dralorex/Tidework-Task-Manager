/**
 * Seeds an owner, workspace, and folder for the task-delete Playwright test.
 * Requires a Postgres DATABASE_URL (Neon).
 * Usage: npx tsx e2e/fixtures/seed-task-delete.ts
 */
import { PrismaNeon } from "@prisma/adapter-neon";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import { PrismaClient } from "../../src/generated/prisma/client";
import { getDatabaseUrl } from "../../src/lib/db-url";

const SESSION_COOKIE = "rowgon_session";

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaNeon({ connectionString: getDatabaseUrl() }),
  });

  const passwordHash = await bcrypt.hash("password123", 10);
  const username = `e2e_del_${nanoid(6)}`;
  const user = await prisma.user.create({
    data: {
      username,
      passwordHash,
      email: `${username}@rowgon.test`,
      interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
    },
  });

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

  await prisma.$disconnect();

  process.stdout.write(
    JSON.stringify({
      username,
      cookieName: SESSION_COOKIE,
      cookieValue: token,
      workspaceId: workspace.id,
      folderId: folder.id,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
