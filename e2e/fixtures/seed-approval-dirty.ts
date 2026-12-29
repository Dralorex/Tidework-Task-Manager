/**
 * Seeds an owner and two members for the approval dirty-set Playwright test.
 * Usage: npx tsx e2e/fixtures/seed-approval-dirty.ts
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
  const extraUserIds: string[] = [];
  let seeded = false;

  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_ap_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    userId = user.id;
    const memberA = await prisma.user.create({
      data: {
        username: `e2e_ap_a_${nanoid(6)}`,
        passwordHash,
        email: `e2e_ap_a_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    extraUserIds.push(memberA.id);
    const memberB = await prisma.user.create({
      data: {
        username: `e2e_ap_b_${nanoid(6)}`,
        passwordHash,
        email: `e2e_ap_b_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    extraUserIds.push(memberB.id);
    const workspace = await prisma.workspace.create({
      data: {
        name: `Approval E2E ${nanoid(4)}`,
        ownerId: user.id,
        memberships: {
          create: [
            { userId: user.id, role: "OWNER", mustSendApproval: false },
            { userId: memberA.id, role: "MEMBER", mustSendApproval: false },
            { userId: memberB.id, role: "MEMBER", mustSendApproval: false },
          ],
        },
      },
    });
    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });
    writeFixtureAuth("approval-dirty", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        userId: user.id,
        memberAId: memberA.id,
        memberBId: memberB.id,
        memberAUsername: memberA.username,
        memberBUsername: memberB.username,
        workspaceId: workspace.id,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.workspace.deleteMany({ where: { ownerId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.user.deleteMany({ where: { id: { in: extraUserIds } } });
        clearFixtureAuth("approval-dirty");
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
