import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PrismaClient } from "../generated/prisma/client";
import { e2eDatabaseDecision } from "../../e2e/fixtures/guard";
import { canAccessFolder, toFolderAccessRow } from "./folder-permissions";
import { createPrismaAdapter } from "./prisma-adapter";
import { hiddenFolderTaskDetail } from "./task-detail-access";

function testDatabaseUrl() {
  return (
    process.env.DATABASE_URL?.trim() ||
    process.env.rowgon_storage_DATABASE_URL?.trim() ||
    ""
  );
}

function canSeedTestDatabase() {
  const url = testDatabaseUrl();
  if (!url) return false;
  return e2eDatabaseDecision({ url, allowFlag: true, nodeEnv: "test" }).ok;
}

describe("task detail folder access", () => {
  it("returns nothing from a hidden-folder task on a seeded database", async (t) => {
    if (!canSeedTestDatabase()) {
      t.skip("Needs a local or test-named database.");
      return;
    }

    const prisma = new PrismaClient({
      adapter: createPrismaAdapter(testDatabaseUrl()),
    });
    const stamp = `sec_detail_${Date.now()}`;
    let ownerId: string | undefined;
    let memberId: string | undefined;
    let workspaceId: string | undefined;

    try {
      const owner = await prisma.user.create({
        data: { username: `${stamp}_owner`, passwordHash: "x" },
      });
      ownerId = owner.id;
      const member = await prisma.user.create({
        data: { username: `${stamp}_member`, passwordHash: "x" },
      });
      memberId = member.id;
      const workspace = await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: owner.id,
          memberships: {
            create: [
              { userId: owner.id, role: "OWNER" },
              { userId: member.id, role: "MEMBER" },
            ],
          },
        },
      });
      workspaceId = workspace.id;
      const role = await prisma.workspaceRole.create({
        data: { workspaceId: workspace.id, name: "Insiders" },
      });
      const hidden = await prisma.folder.create({
        data: {
          workspaceId: workspace.id,
          name: "Hidden",
          hideFromUnauthorized: true,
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
      const task = await prisma.task.create({
        data: {
          workspaceId: workspace.id,
          folderId: hidden.id,
          name: "Secret checklist task",
          createdById: owner.id,
          checklistItems: { create: { label: "private-step", sortOrder: 0 } },
          comments: {
            create: { authorId: owner.id, body: "private-comment" },
          },
          activities: {
            create: { actorId: owner.id, type: "created", message: "created secret" },
          },
        },
      });

      const memberMembership = await prisma.membership.findUniqueOrThrow({
        where: {
          workspaceId_userId: { workspaceId: workspace.id, userId: member.id },
        },
      });
      const folders = await prisma.folder.findMany({
        where: { workspaceId: workspace.id },
        include: {
          requiredRoles: {
            select: {
              roleId: true,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: true,
              role: { select: { hideFolders: true } },
            },
          },
        },
      });
      const byId = new Map(
        folders.map((folder) => [folder.id, toFolderAccessRow(folder)]),
      );
      const memberRoleIds = new Set(
        (
          await prisma.membershipRole.findMany({
            where: { membershipId: memberMembership.id },
            select: { roleId: true },
          })
        ).map((row) => row.roleId),
      );
      const canView = canAccessFolder(hidden.id, byId, memberRoleIds, {
        membershipRole: "MEMBER",
      });
      assert.equal(canView, false);

      const stored = await prisma.task.findUniqueOrThrow({
        where: { id: task.id },
        include: { checklistItems: true, comments: true, activities: true },
      });
      assert.equal(stored.checklistItems[0]?.label, "private-step");
      assert.equal(stored.comments[0]?.body, "private-comment");

      const detail = canView
        ? {
            ok: true as const,
            checklistItems: stored.checklistItems,
            comments: stored.comments,
            activities: stored.activities,
          }
        : hiddenFolderTaskDetail();
      assert.equal(detail.ok, false);
      assert.equal("checklistItems" in detail, false);
      assert.equal("activities" in detail, false);
      assert.equal("comments" in detail, false);
      assert.equal("name" in detail, false);
      assert.equal(JSON.stringify(detail).includes("private-step"), false);
      assert.equal(JSON.stringify(detail).includes("private-comment"), false);
    } finally {
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      if (ownerId || memberId) {
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, memberId].filter(Boolean) as string[] } },
        });
      }
      await prisma.$disconnect();
    }
  });
});
