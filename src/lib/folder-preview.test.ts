import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PrismaClient } from "../generated/prisma/client";
import { e2eDatabaseDecision } from "../../e2e/fixtures/guard";
import {
  previewPrivateDataUserId,
  previewTargetIsCurrentMember,
} from "./folder-preview";
import { createPrismaAdapter } from "./prisma-adapter";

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

describe("workspace preview privacy", () => {
  it("loads no private tags that belong to the previewed member", async (t) => {
    if (!canSeedTestDatabase()) {
      t.skip("Needs a local or test-named database.");
      return;
    }

    const prisma = new PrismaClient({
      adapter: createPrismaAdapter(testDatabaseUrl()),
    });
    const stamp = `sec_preview_${Date.now()}`;
    let adminId: string | undefined;
    let memberId: string | undefined;
    let workspaceId: string | undefined;

    try {
      const admin = await prisma.user.create({
        data: { username: `${stamp}_admin`, passwordHash: "x" },
      });
      adminId = admin.id;
      const member = await prisma.user.create({
        data: { username: `${stamp}_member`, passwordHash: "x" },
      });
      memberId = member.id;
      const workspace = await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: admin.id,
          memberships: {
            create: [
              { userId: admin.id, role: "OWNER" },
              { userId: member.id, role: "MEMBER" },
            ],
          },
        },
      });
      workspaceId = workspace.id;
      await prisma.tag.createMany({
        data: [
          {
            workspaceId: workspace.id,
            name: "admin-secret",
            isPublic: false,
            creatorId: admin.id,
          },
          {
            workspaceId: workspace.id,
            name: "member-secret",
            isPublic: false,
            creatorId: member.id,
          },
        ],
      });

      const privateUserId = previewPrivateDataUserId(admin.id);
      assert.equal(privateUserId, admin.id);
      const privateTagsForUser = await prisma.tag.findMany({
        where: {
          workspaceId: workspace.id,
          isPublic: false,
          creatorId: privateUserId,
        },
        orderBy: { name: "asc" },
        select: { name: true, creatorId: true },
      });
      assert.deepEqual(
        privateTagsForUser.map((tag) => tag.name),
        ["admin-secret"],
      );
      assert.equal(
        privateTagsForUser.some((tag) => tag.creatorId === member.id),
        false,
      );
      assert.equal(
        privateTagsForUser.some((tag) => tag.name === "member-secret"),
        false,
      );
    } finally {
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      if (adminId || memberId) {
        await prisma.user.deleteMany({
          where: { id: { in: [adminId, memberId].filter(Boolean) as string[] } },
        });
      }
      await prisma.$disconnect();
    }
  });

  it("rejects a deleted or missing preview target", () => {
    assert.equal(
      previewTargetIsCurrentMember({ membershipFound: true, deletedAt: null }),
      true,
    );
    assert.equal(
      previewTargetIsCurrentMember({
        membershipFound: true,
        deletedAt: new Date(),
      }),
      false,
    );
    assert.equal(
      previewTargetIsCurrentMember({ membershipFound: false, deletedAt: null }),
      false,
    );
  });
});
