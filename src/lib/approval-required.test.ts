import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import { canCompleteOwnTask, defaultMustSendApproval } from "./task-complete";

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

const skipDb = !canSeedTestDatabase();
const stamp = `r8p3-${Date.now()}`;

type UpdateApprovalRequiredAction =
  typeof import("../app/actions/workspaces").updateApprovalRequiredAction;

let updateApprovalRequiredAction: UpdateApprovalRequiredAction;
let workspaceId = "";
let ownerToken = "";
let adminToken = "";
let ownerId = "";
let memberId = "";

function form(
  entries: Record<string, string>,
  requiredIds: string[] = [],
  memberIds: string[] = [],
  membershipIds: string[] = [],
) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  for (const id of requiredIds) fd.append("mustSendApproval", id);
  for (const id of memberIds) fd.append("memberId", id);
  for (const id of membershipIds) fd.append("membershipId", id);
  return fd;
}

describe("workspace approval rules", () => {
  it("defaults editor and member to sending work for review", () => {
    assert.equal(defaultMustSendApproval("EDITOR"), true);
    assert.equal(defaultMustSendApproval("MEMBER"), true);
    assert.equal(
      canCompleteOwnTask({
        role: "EDITOR",
        mustSendApproval: true,
        memberCount: 3,
        canReviewFolder: false,
        assigneeId: "ed",
        userId: "ed",
        status: "CLAIMED",
      }),
      false,
    );
  });

  describe(
    "owner approval save",
    { skip: skipDb ? "Needs a local or test-named database." : false },
    () => {
      before(async () => {
        ({ updateApprovalRequiredAction } = await import(
          "../app/actions/workspaces"
        ));
        const owner = await prisma.user.create({
          data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
        });
        ownerId = owner.id;
        const admin = await prisma.user.create({
          data: { username: `${stamp}-admin`, passwordHash: "test-hash" },
        });
        const member = await prisma.user.create({
          data: { username: `${stamp}-member`, passwordHash: "test-hash" },
        });
        memberId = member.id;
        const workspace = await prisma.workspace.create({
          data: { name: `${stamp}-ws`, ownerId: owner.id },
        });
        workspaceId = workspace.id;
        await prisma.membership.create({
          data: {
            workspaceId,
            userId: owner.id,
            role: "OWNER",
            mustSendApproval: false,
          },
        });
        await prisma.membership.create({
          data: {
            workspaceId,
            userId: admin.id,
            role: "ADMIN",
            mustSendApproval: false,
          },
        });
        await prisma.membership.create({
          data: {
            workspaceId,
            userId: member.id,
            role: "MEMBER",
            mustSendApproval: true,
          },
        });
        ownerToken = randomSessionToken();
        adminToken = randomSessionToken();
        await prisma.session.create({
          data: {
            token: ownerToken,
            userId: owner.id,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          },
        });
        await prisma.session.create({
          data: {
            token: adminToken,
            userId: admin.id,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          },
        });
      });

      after(async () => {
        sessionToken = "";
        if (workspaceId) {
          await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
        }
        await prisma.user.deleteMany({
          where: { username: { startsWith: stamp } },
        });
      });

      it("lets only the owner save who still sends work for approval", async () => {
        const ownerMembership = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: ownerId } },
        });
        const memberMembership = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: memberId } },
        });
        sessionToken = adminToken;
        const denied = await updateApprovalRequiredAction(
          null,
          form(
            { workspaceId },
            [memberId],
            [memberId],
            [memberMembership.id],
          ),
        );
        assert.equal(denied.ok, false);

        sessionToken = ownerToken;
        const saved = await updateApprovalRequiredAction(
          null,
          form(
            { workspaceId },
            [ownerId],
            [ownerId],
            [ownerMembership.id],
          ),
        );
        assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
        const owner = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: ownerId } },
        });
        const member = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: memberId } },
        });
        assert.equal(owner.mustSendApproval, true);
        assert.equal(member.mustSendApproval, true);
      });

      it("refuses to overwrite an approval setting that changed since the form loaded", async () => {
        sessionToken = ownerToken;
        const membership = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: memberId } },
        });
        // The form was drawn with the opposite of what is stored now.
        const stale = form({ workspaceId }, [], [memberId], [membership.id]);
        stale.append(
          "expectedMustSendApproval",
          membership.mustSendApproval ? "0" : "1",
        );
        const result = await updateApprovalRequiredAction(null, stale);
        assert.equal(result.ok, false);
        if (!result.ok) assert.match(result.error, /out of date/);
        const stored = await prisma.membership.findUniqueOrThrow({
          where: { id: membership.id },
        });
        assert.equal(stored.mustSendApproval, membership.mustSendApproval);
      });

      it("surfaces a same-member approval conflict instead of saving stale memberships", async () => {
        sessionToken = ownerToken;
        const memberMembership = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: memberId } },
        });
        await prisma.membership.delete({ where: { id: memberMembership.id } });
        const rejoined = await prisma.membership.create({
          data: {
            workspaceId,
            userId: memberId,
            role: "MEMBER",
            mustSendApproval: true,
          },
        });
        const stale = await updateApprovalRequiredAction(
          null,
          form(
            { workspaceId },
            [],
            [memberId],
            [memberMembership.id],
          ),
        );
        assert.equal(stale.ok, false);
        if (!stale.ok) {
          assert.match(stale.error, /out of date/);
        }
        const stored = await prisma.membership.findUniqueOrThrow({
          where: { id: rejoined.id },
        });
        assert.equal(stored.mustSendApproval, true);
      });
    },
  );
});
