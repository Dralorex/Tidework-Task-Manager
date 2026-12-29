import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";

let sessionToken = "";

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) =>
        name === "rowgon_session" && sessionToken
          ? { value: sessionToken }
          : undefined,
      set: () => {},
      delete: () => {},
    }),
    headers: async () => new Headers(),
  },
});

mock.module("next/cache", {
  namedExports: {
    revalidatePath: () => {},
    revalidateTag: () => {},
  },
});

mock.module("next/navigation", {
  namedExports: {
    redirect: (url: string) => {
      const error = new Error("NEXT_REDIRECT") as Error & { digest: string };
      error.digest = `NEXT_REDIRECT;replace;${url};307;`;
      throw error;
    },
  },
});

import { prisma } from "./db";
import { syncWorkspaceGroupMembers } from "./workspace-group-chats";

const skipDb = !canSeedTestDatabase();
const stamp = `group-sync-${Date.now()}`;

describe("workspace group sync", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  let ownerId = "";
  let memberId = "";
  let workspaceId = "";
  let groupId = "";
  let ownerToken = "";

  before(async () => {
    const owner = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    ownerId = owner.id;
    ownerToken = randomSessionToken();
    await prisma.session.create({
      data: {
        token: ownerToken,
        userId: owner.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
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
    sessionToken = ownerToken;
    const { kickMemberAction } = await import("../app/actions/workspaces");
    const form = new FormData();
    form.set("workspaceId", workspaceId);
    form.set("memberUserId", memberId);
    await Promise.all([
      kickMemberAction(null, form),
      syncWorkspaceGroupMembers(workspaceId),
      syncWorkspaceGroupMembers(workspaceId),
    ]);
    const membership = await prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: memberId } },
    });
    assert.equal(membership, null);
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
