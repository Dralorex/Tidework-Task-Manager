/**
 * Seeds an owner, a member, and a hidden folder for payload checks.
 * Usage: npx tsx e2e/fixtures/seed-hidden-round10.ts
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
  let ownerId: string | undefined;
  let memberId: string | undefined;
  let editorId: string | undefined;
  let seeded = false;

  try {
    const passwordHash = await bcrypt.hash(randomFixturePassword(), 10);
    const owner = await prisma.user.create({
      data: {
        username: `e2e_hid_o_${nanoid(6)}`,
        passwordHash,
        email: `e2e_hid_o_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    ownerId = owner.id;
    const member = await prisma.user.create({
      data: {
        username: `e2e_hid_m_${nanoid(6)}`,
        passwordHash,
        email: `e2e_hid_m_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    memberId = member.id;
    const editor = await prisma.user.create({
      data: {
        username: `e2e_hid_e_${nanoid(6)}`,
        passwordHash,
        email: `e2e_hid_e_${nanoid(6)}@rowgon.test`,
        interfacePrefsJson: JSON.stringify({ onboarding: "hide" }),
      },
    });
    editorId = editor.id;
    const workspace = await prisma.workspace.create({
      data: {
        name: `Hidden E2E ${nanoid(4)}`,
        ownerId: owner.id,
        memberships: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER" },
            { userId: editor.id, role: "EDITOR" },
          ],
        },
      },
    });
    const hiddenName = `SecretVault${nanoid(4)}`;
    const hiddenRoleName = `SecretRole${nanoid(4)}`;
    const hiddenRole = await prisma.workspaceRole.create({
      data: { workspaceId: workspace.id, name: hiddenRoleName },
    });
    const hidden = await prisma.folder.create({
      data: {
        workspaceId: workspace.id,
        name: hiddenName,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: hiddenRole.id,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const open = await prisma.folder.create({
      data: { workspaceId: workspace.id, name: "Open board" },
    });
    await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        folderId: hidden.id,
        name: "hidden-done",
        createdById: owner.id,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        folderId: open.id,
        name: "open-done",
        createdById: editor.id,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    const legacyTitle = `LegacySecretTitle${nanoid(4)}`;
    const legacyBody = `LegacySecretBody${nanoid(4)}`;
    await prisma.notification.create({
      data: {
        userId: editor.id,
        type: "TASK_ASSIGNED",
        title: legacyTitle,
        body: legacyBody,
        meta: JSON.stringify({
          workspaceId: workspace.id,
          folderId: hidden.id,
        }),
      },
    });
    await prisma.notification.create({
      data: {
        userId: editor.id,
        type: "TASK_ASSIGNED",
        title: `${legacyTitle}-null`,
        body: `${legacyBody}-null`,
        meta: JSON.stringify({
          workspaceId: workspace.id,
          folderId: hidden.id,
          taskId: null,
        }),
      },
    });

    const ownerToken = nanoid(48);
    const memberToken = nanoid(48);
    const editorToken = nanoid(48);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.session.create({
      data: { token: ownerToken, userId: owner.id, expiresAt },
    });
    await prisma.session.create({
      data: { token: memberToken, userId: member.id, expiresAt },
    });
    await prisma.session.create({
      data: { token: editorToken, userId: editor.id, expiresAt },
    });
    writeFixtureAuth("hidden-round10-owner", {
      cookieName: SESSION_COOKIE,
      cookieValue: ownerToken,
    });
    writeFixtureAuth("hidden-round10-member", {
      cookieName: SESSION_COOKIE,
      cookieValue: memberToken,
    });
    writeFixtureAuth("hidden-round10-editor", {
      cookieName: SESSION_COOKIE,
      cookieValue: editorToken,
    });
    process.stdout.write(
      JSON.stringify({
        ownerId: owner.id,
        memberId: member.id,
        editorId: editor.id,
        workspaceId: workspace.id,
        hiddenFolderId: hidden.id,
        hiddenFolderName: hiddenName,
        hiddenRoleId: hiddenRole.id,
        hiddenRoleName,
        legacyTitle,
        legacyBody,
        openFolderId: open.id,
      }),
    );
    seeded = true;
  } finally {
    // Close the connection even when the cleanup itself fails.
    try {
      if (!seeded) {
        if (ownerId) {
          await prisma.workspace.deleteMany({ where: { ownerId } });
          await prisma.user.deleteMany({ where: { id: ownerId } });
        }
        if (memberId) await prisma.user.deleteMany({ where: { id: memberId } });
        if (editorId) await prisma.user.deleteMany({ where: { id: editorId } });
        clearFixtureAuth("hidden-round10-owner");
        clearFixtureAuth("hidden-round10-member");
        clearFixtureAuth("hidden-round10-editor");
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
