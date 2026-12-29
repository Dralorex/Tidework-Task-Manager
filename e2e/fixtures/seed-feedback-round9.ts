/**
 * Seeds owner workspace data for round-9 feedback Playwright checks.
 * Usage: npx tsx e2e/fixtures/seed-feedback-round9.ts
 */
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import { PrismaClient } from "../../src/generated/prisma/client";
import { createPrismaAdapter } from "../../src/lib/prisma-adapter";
import { generatePromoCode, PROMO_KIND_ALL_PLANS } from "../../src/lib/promo-code";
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
  if (process.argv[2] === "cleanup-promo") {
    const promoCodeId = process.argv[3];
    if (!promoCodeId) throw new Error("promoCodeId required");
    try {
      await prisma.promoCode.deleteMany({ where: { id: promoCodeId } });
    } finally {
      await prisma.$disconnect();
    }
    return;
  }
  let userId: string | undefined;
  let promoCodeId: string | undefined;
  let seeded = false;
  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_fb_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
        timeZone: "Pacific/Pago_Pago",
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    userId = user.id;
    const workspace = await prisma.workspace.create({
      data: {
        name: `Feedback E2E ${nanoid(4)}`,
        ownerId: user.id,
        memberships: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const folder = await prisma.folder.create({
      data: { workspaceId: workspace.id, name: "Board" },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        folderId: folder.id,
        name: "Review me",
        createdById: user.id,
        assigneeId: user.id,
        status: "IN_REVIEW",
      },
    });
    const promoCode = generatePromoCode();
    const promo = await prisma.promoCode.create({
      data: {
        code: promoCode,
        kind: PROMO_KIND_ALL_PLANS,
        maxRedemptions: 1,
        note: "e2e feedback-round9",
      },
    });
    promoCodeId = promo.id;
    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });
    writeFixtureAuth("feedback-round9", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        userId: user.id,
        workspaceId: workspace.id,
        taskId: task.id,
        taskName: task.name,
        promoCode,
        promoCodeId: promo.id,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.workspace.deleteMany({ where: { ownerId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        clearFixtureAuth("feedback-round9");
      }
      if (!seeded && promoCodeId) {
        await prisma.promoCode.deleteMany({ where: { id: promoCodeId } });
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
