/**
 * Seeds an owner, roles, and folders for the roles-matrix Playwright test.
 * Usage: npx tsx e2e/fixtures/seed-folder-matrix.ts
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
  let unroledId: string | undefined;
  let seeded = false;

  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const username = `e2e_mx_${nanoid(6)}`;
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        email: `${username}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    userId = user.id;

    const unroled = await prisma.user.create({
      data: {
        username: `e2e_mx_un_${nanoid(6)}`,
        passwordHash,
        email: `e2e_mx_un_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    unroledId = unroled.id;

    const workspace = await prisma.workspace.create({
      data: {
        name: `Matrix E2E ${nanoid(4)}`,
        ownerId: user.id,
        memberships: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: unroled.id, role: "MEMBER" },
          ],
        },
      },
    });

    const role = await prisma.workspaceRole.create({
      data: { workspaceId: workspace.id, name: "Designers" },
    });

    const always = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        name: "Lobby",
        hideFromUnauthorized: true,
        alwaysAccessible: true,
        requiredRoles: {
          create: {
            roleId: role.id,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const open = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        name: "Open board",
      },
    });
    const alwaysChild = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        parentId: always.id,
        name: "AA child review",
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: role.id,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const openChild = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        parentId: open.id,
        name: "Open child review",
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: role.id,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });

    const token = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt },
    });

    writeFixtureAuth("folder-matrix", {
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    });
    process.stdout.write(
      JSON.stringify({
        userId: user.id,
        extraUserId: unroled.id,
        workspaceId: workspace.id,
        roleName: role.name,
        alwaysFolder: always.name,
        openFolder: open.name,
        alwaysChildFolder: alwaysChild.name,
        openChildFolder: openChild.name,
        unroledUsername: unroled.username,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded && userId) {
        await prisma.workspace.deleteMany({ where: { ownerId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        if (unroledId) await prisma.user.deleteMany({ where: { id: unroledId } });
        clearFixtureAuth("folder-matrix");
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
