import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import { defaultMustSendApproval } from "./task-complete";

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
const stamp = `r6p7-${Date.now()}`;

type UpdateMemberRoleAction =
  typeof import("../app/actions/workspaces").updateMemberRoleAction;
type UpdateApprovalRequiredAction =
  typeof import("../app/actions/workspaces").updateApprovalRequiredAction;
type LeaveWorkspaceAction =
  typeof import("../app/actions/workspaces").leaveWorkspaceAction;
type InviteMemberAction =
  typeof import("../app/actions/workspaces").inviteMemberAction;
type AcceptInviteAction =
  typeof import("../app/actions/workspaces").acceptInviteAction;

let updateMemberRoleAction: UpdateMemberRoleAction;
let updateApprovalRequiredAction: UpdateApprovalRequiredAction;
let leaveWorkspaceAction: LeaveWorkspaceAction;
let inviteMemberAction: InviteMemberAction;
let acceptInviteAction: AcceptInviteAction;

let workspaceId = "";
let ownerToken = "";
let ownerId = "";
let memberAId = "";
let memberAToken = "";
let memberAUsername = "";
let memberBId = "";

function form(
  entries: Record<string, string>,
  extras: string[] = [],
  memberIds: string[] = [],
  membershipIds: string[] = [],
) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  for (const id of extras) fd.append("mustSendApproval", id);
  for (const id of memberIds) fd.append("memberId", id);
  for (const id of membershipIds) fd.append("membershipId", id);
  return fd;
}

async function approvalForm(
  extras: string[],
  memberIds: string[],
) {
  const rows = await prisma.membership.findMany({
    where: { workspaceId, userId: { in: memberIds } },
    select: { id: true, userId: true },
  });
  const byUser = new Map(rows.map((row) => [row.userId, row.id]));
  return form(
    { workspaceId },
    extras,
    memberIds,
    memberIds.map((id) => byUser.get(id) ?? ""),
  );
}

async function membershipFlags(userId: string) {
  return prisma.membership.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { id: true, role: true, mustSendApproval: true },
  });
}

async function approvalSnapshot() {
  const members = await prisma.membership.findMany({
    where: { workspaceId },
    select: { userId: true, role: true, mustSendApproval: true },
    orderBy: { userId: "asc" },
  });
  return members;
}

async function acceptInviteAs(token: string, inviteToken: string) {
  sessionToken = token;
  try {
    return await acceptInviteAction(null, form({ token: inviteToken }));
  } catch (err) {
    const digest =
      err && typeof err === "object" && "digest" in err
        ? String((err as { digest?: string }).digest ?? "")
        : "";
    if (digest.startsWith("NEXT_REDIRECT")) return { ok: true as const };
    throw err;
  }
}

describe(
  "role change and rejoin approval flags",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      ({
        updateMemberRoleAction,
        updateApprovalRequiredAction,
        leaveWorkspaceAction,
        inviteMemberAction,
        acceptInviteAction,
      } = await import("../app/actions/workspaces"));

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

      const memberA = await prisma.user.create({
        data: { username: `${stamp}-a`, passwordHash: "test-hash" },
      });
      memberAId = memberA.id;
      memberAUsername = memberA.username;
      memberAToken = randomSessionToken();
      await prisma.session.create({
        data: {
          token: memberAToken,
          userId: memberA.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });

      const memberB = await prisma.user.create({
        data: { username: `${stamp}-b`, passwordHash: "test-hash" },
      });
      memberBId = memberB.id;

      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-ws`, ownerId: owner.id },
      });
      workspaceId = workspace.id;
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: owner.id,
          role: "OWNER",
          mustSendApproval: true,
        },
      });
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: memberA.id,
          role: "MEMBER",
          mustSendApproval: true,
        },
      });
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: memberB.id,
          role: "EDITOR",
          mustSendApproval: false,
        },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 10,
          compAllPlans: true,
        },
      });
    });

    after(async () => {
      sessionToken = "";
      if (workspaceId) {
        await prisma.workspace
          .delete({ where: { id: workspaceId } })
          .catch(() => null);
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("role changes twice leave owner approval settings and other members unchanged", async () => {
      sessionToken = ownerToken;
      const saved = await updateApprovalRequiredAction(
        null,
        await approvalForm([ownerId, memberAId], [ownerId, memberAId, memberBId]),
      );
      assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
      const before = await approvalSnapshot();
      assert.equal(
        before.find((row) => row.userId === ownerId)?.mustSendApproval,
        true,
      );
      assert.equal(
        before.find((row) => row.userId === memberBId)?.mustSendApproval,
        false,
      );

      const first = await updateMemberRoleAction(
        null,
        form({ workspaceId, memberUserId: memberAId, role: "EDITOR" }),
      );
      assert.equal(first.ok, true, first.ok ? "" : first.error);
      const second = await updateMemberRoleAction(
        null,
        form({ workspaceId, memberUserId: memberAId, role: "ADMIN" }),
      );
      assert.equal(second.ok, true, second.ok ? "" : second.error);

      const after = await approvalSnapshot();
      assert.equal(
        after.find((row) => row.userId === memberAId)?.role,
        "ADMIN",
      );
      assert.equal(
        after.find((row) => row.userId === memberAId)?.mustSendApproval,
        before.find((row) => row.userId === memberAId)?.mustSendApproval,
      );
      for (const row of before) {
        if (row.userId === memberAId) continue;
        const next = after.find((item) => item.userId === row.userId);
        assert.deepEqual(next, row);
      }
    });

    it("role change on member A does not alter member B approval flags", async () => {
      sessionToken = ownerToken;
      const beforeB = await membershipFlags(memberBId);
      const changed = await updateMemberRoleAction(
        null,
        form({ workspaceId, memberUserId: memberAId, role: "MEMBER" }),
      );
      assert.equal(changed.ok, true, changed.ok ? "" : changed.error);
      const afterB = await membershipFlags(memberBId);
      assert.equal(afterB.mustSendApproval, beforeB.mustSendApproval);
      assert.equal(afterB.role, beforeB.role);
    });

    it("rejoin uses the current role default instead of the previous flag", async () => {
      sessionToken = ownerToken;
      await prisma.membership.update({
        where: { workspaceId_userId: { workspaceId, userId: memberAId } },
        data: { role: "MEMBER", mustSendApproval: true },
      });
      sessionToken = memberAToken;
      const left = await leaveWorkspaceAction(null, form({ workspaceId }));
      assert.equal(left.ok, true, left.ok ? "" : left.error);

      sessionToken = ownerToken;
      const invitedAdmin = await inviteMemberAction(
        null,
        form({
          workspaceId,
          target: memberAUsername,
          role: "ADMIN",
        }),
      );
      assert.equal(
        invitedAdmin.ok,
        true,
        invitedAdmin.ok ? "" : invitedAdmin.error,
      );
      const adminInvite = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId,
          targetUsername: memberAUsername,
          status: "PENDING",
        },
      });
      const rejoinedAdmin = await acceptInviteAs(
        memberAToken,
        adminInvite.token,
      );
      assert.equal(rejoinedAdmin.ok, true);
      const afterAdmin = await membershipFlags(memberAId);
      assert.equal(afterAdmin.role, "ADMIN");
      assert.equal(afterAdmin.mustSendApproval, defaultMustSendApproval("ADMIN"));
      assert.equal(afterAdmin.mustSendApproval, false);

      sessionToken = memberAToken;
      const leftAgain = await leaveWorkspaceAction(null, form({ workspaceId }));
      assert.equal(leftAgain.ok, true, leftAgain.ok ? "" : leftAgain.error);

      sessionToken = ownerToken;
      const invitedMember = await inviteMemberAction(
        null,
        form({
          workspaceId,
          target: memberAUsername,
          role: "MEMBER",
        }),
      );
      assert.equal(
        invitedMember.ok,
        true,
        invitedMember.ok ? "" : invitedMember.error,
      );
      const memberInvite = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId,
          targetUsername: memberAUsername,
          status: "PENDING",
        },
      });
      const rejoinedMember = await acceptInviteAs(
        memberAToken,
        memberInvite.token,
      );
      assert.equal(rejoinedMember.ok, true);
      const afterMember = await membershipFlags(memberAId);
      assert.equal(afterMember.role, "MEMBER");
      assert.equal(
        afterMember.mustSendApproval,
        defaultMustSendApproval("MEMBER"),
      );
      assert.equal(afterMember.mustSendApproval, true);
    });

    it("two sessions saving different dirty members both persist", async () => {
      sessionToken = ownerToken;
      await prisma.membership.update({
        where: { workspaceId_userId: { workspaceId, userId: memberAId } },
        data: { mustSendApproval: false },
      });
      await prisma.membership.update({
        where: { workspaceId_userId: { workspaceId, userId: memberBId } },
        data: { mustSendApproval: false },
      });
      const [first, second] = await Promise.all([
        updateApprovalRequiredAction(
          null,
          await approvalForm([memberAId], [memberAId]),
        ),
        updateApprovalRequiredAction(
          null,
          await approvalForm([memberBId], [memberBId]),
        ),
      ]);
      assert.equal(first.ok, true, first.ok ? "" : first.error);
      assert.equal(second.ok, true, second.ok ? "" : second.error);
      const afterA = await membershipFlags(memberAId);
      const afterB = await membershipFlags(memberBId);
      assert.equal(afterA.mustSendApproval, true);
      assert.equal(afterB.mustSendApproval, true);
    });

    it("stale save after a member joins leaves the new member flag unchanged", async () => {
      sessionToken = ownerToken;
      const beforeJoin = await approvalSnapshot();
      const joiner = await prisma.user.create({
        data: { username: `${stamp}-join`, passwordHash: "test-hash" },
      });
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: joiner.id,
          role: "MEMBER",
          mustSendApproval: true,
        },
      });
      const stale = await updateApprovalRequiredAction(
        null,
        await approvalForm(
          beforeJoin.filter((row) => row.mustSendApproval).map((row) => row.userId),
          beforeJoin.map((row) => row.userId),
        ),
      );
      assert.equal(stale.ok, true, stale.ok ? "" : stale.error);
      const joined = await membershipFlags(joiner.id);
      assert.equal(joined.mustSendApproval, true);
    });

    it("save listing only reviewers leaves editor and member flags unchanged", async () => {
      sessionToken = ownerToken;
      await prisma.membership.update({
        where: { workspaceId_userId: { workspaceId, userId: memberBId } },
        data: { mustSendApproval: true },
      });
      const beforeA = await membershipFlags(memberAId);
      const beforeB = await membershipFlags(memberBId);
      const saved = await updateApprovalRequiredAction(
        null,
        await approvalForm([ownerId], [ownerId]),
      );
      assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
      const afterA = await membershipFlags(memberAId);
      const afterB = await membershipFlags(memberBId);
      assert.equal(afterA.mustSendApproval, beforeA.mustSendApproval);
      assert.equal(afterB.mustSendApproval, beforeB.mustSendApproval);
      const ownerFlags = await membershipFlags(ownerId);
      assert.equal(ownerFlags.mustSendApproval, true);
    });

    it("active member re-accepting an invite keeps one membership and the same flags", async () => {
      const before = await membershipFlags(memberAId);
      const invite = await prisma.invite.create({
        data: {
          workspaceId,
          invitedById: ownerId,
          targetUsername: memberAUsername,
          role: "EDITOR",
          token: `${stamp}-reaccept`,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const accepted = await acceptInviteAs(memberAToken, invite.token);
      assert.equal(accepted.ok, true);
      const rows = await prisma.membership.findMany({
        where: { workspaceId, userId: memberAId },
      });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.id, before.id);
      assert.equal(rows[0]?.role, "EDITOR");
      assert.equal(rows[0]?.mustSendApproval, defaultMustSendApproval("EDITOR"));
    });

    it("OWNER accepting an ADMIN invite stays OWNER", async () => {
      const invite = await prisma.invite.create({
        data: {
          workspaceId,
          invitedById: ownerId,
          targetUsername: (
            await prisma.user.findUniqueOrThrow({
              where: { id: ownerId },
              select: { username: true },
            })
          ).username,
          role: "ADMIN",
          token: `${stamp}-owner-admin`,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const accepted = await acceptInviteAs(ownerToken, invite.token);
      assert.equal(accepted.ok, true);
      const ownerMembership = await membershipFlags(ownerId);
      assert.equal(ownerMembership.role, "OWNER");
    });
  },
);
