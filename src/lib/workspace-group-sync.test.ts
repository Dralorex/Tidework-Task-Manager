import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { prisma } from "./db";
import { syncWorkspaceGroupMembers } from "./workspace-group-chats";

const skipDb = !canSeedTestDatabase();
const stamp = `group-sync-${Date.now()}`;

describe("workspace group sync", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  let ownerId = "";
  let memberId = "";
  let workspaceId = "";
  let groupId = "";

  before(async () => {
    const owner = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    ownerId = owner.id;
    const member = await prisma.user.create({
      data: { username: `${stamp}-member`, passwordHash: "test-hash" },
    });
    memberId = member.id;
    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId },
    });
    workspaceId = workspace.id;
    await prisma.membership.create({
      data: { workspaceId, userId: ownerId, role: "OWNER" },
    });
    await prisma.membership.create({
      data: { workspaceId, userId: memberId, role: "MEMBER" },
    });
    const group = await prisma.chatGroup.create({
      data: {
        name: `${stamp}-group`,
        workspaceId,
        createdById: ownerId,
        members: { create: [{ userId: ownerId }, { userId: memberId }] },
      },
    });
    groupId = group.id;
  });

  after(async () => {
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
    }
    await prisma.user.deleteMany({
      where: { username: { startsWith: stamp } },
    });
  });

  it("does not re-add a kicked member after a stale sync", async () => {
    await prisma.membership.deleteMany({
      where: { workspaceId, userId: memberId },
    });
    await Promise.all([
      syncWorkspaceGroupMembers(workspaceId),
      syncWorkspaceGroupMembers(workspaceId),
    ]);
    const members = await prisma.chatMember.findMany({
      where: { groupId },
      select: { userId: true },
    });
    assert.equal(
      members.some((row) => row.userId === memberId),
      false,
    );
    assert.equal(
      members.some((row) => row.userId === ownerId),
      true,
    );
  });
});
