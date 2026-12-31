/**
 * Seeds an owner and folder for the same-tick double-submit check.
 * Usage: npx tsx e2e/fixtures/seed-forms-round10.ts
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
  let inviteeId: string | undefined;
  let seeded = false;
  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_fm_${nanoid(6).replace(/[^a-zA-Z0-9_]/g, "x")}`;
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
        name: `Forms E2E ${nanoid(4)}`,
        ownerId: user.id,
        memberships: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const folder = await prisma.folder.create({
      data: { workspaceId: workspace.id, name: "Inbox" },
    });
    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });
    writeFixtureAuth("forms-round10", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    const invitee = await prisma.user.create({
      data: {
        username: `e2e_fi_${nanoid(6).replace(/[^a-zA-Z0-9_]/g, "x")}`,
        passwordHash,
        email: `e2e_fi_${nanoid(6).replace(/[^a-zA-Z0-9_]/g, "x")}@rowgon.test`,
      },
    });
    inviteeId = invitee.id;
    process.stdout.write(
      JSON.stringify({
        userId: user.id,
        inviteeId: invitee.id,
        inviteeUsername: invitee.username,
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
        clearFixtureAuth("forms-round10");
      }
      if (!seeded && inviteeId) {
        await prisma.user.deleteMany({ where: { id: inviteeId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
