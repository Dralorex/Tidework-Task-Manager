import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import {
  nextPaymentCalendarDate,
  paymentCalendarBillingWorkspaceIds,
} from "./calendar-payment";

let sessionToken = "";
let failInviteToken = false;

mock.module("nanoid", {
  namedExports: {
    nanoid: (size = 21) => {
      if (failInviteToken) {
        throw new Error("forced invite failure");
      }
      return `tok${Math.random().toString(36).slice(2, 2 + size)}`;
    },
  },
});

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
const stamp = `r6p8-${Date.now()}`;

type InviteMemberAction =
  typeof import("../app/actions/workspaces").inviteMemberAction;
type SaveBillingLocationAction =
  typeof import("../app/actions/billing").saveBillingLocationAction;
type DeclineInviteAction =
  typeof import("../app/actions/workspaces").declineInviteAction;
type AcceptInviteAction =
  typeof import("../app/actions/workspaces").acceptInviteAction;

let inviteMemberAction: InviteMemberAction;
let saveBillingLocationAction: SaveBillingLocationAction;
let declineInviteAction: DeclineInviteAction;
let acceptInviteAction: AcceptInviteAction;

let ownerToken = "";
let ownerId = "";
let bumpWorkspaceId = "";
let capWorkspaceId = "";
let failWorkspaceId = "";
let stripeFailWorkspaceId = "";
let dupWorkspaceId = "";
let masterWorkspaceId = "";
let childWorkspaceId = "";
let organizationId = "";
let orgAdminToken = "";
let orgMemberToken = "";

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

async function makeUser(suffix: string) {
  return prisma.user.create({
    data: { username: `${stamp}-${suffix}`, passwordHash: "test-hash" },
  });
}

async function makeSession(userId: string) {
  const token = randomSessionToken();
  await prisma.session.create({
    data: {
      token,
      userId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return token;
}

async function fillMembers(workspaceId: string, count: number, prefix: string) {
  for (let i = 0; i < count; i += 1) {
    const user = await makeUser(`${prefix}-${i}`);
    await prisma.membership.create({
      data: { workspaceId, userId: user.id, role: "MEMBER" },
    });
  }
}

describe(
  "invite seat bump and org payment calendar",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      ({ inviteMemberAction } = await import("../app/actions/workspaces"));
      ({ saveBillingLocationAction } = await import("../app/actions/billing"));
      ({ declineInviteAction, acceptInviteAction } = await import(
        "../app/actions/workspaces"
      ));

      const owner = await makeUser("owner");
      ownerId = owner.id;
      ownerToken = await makeSession(owner.id);

      const bumpWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-bump`, ownerId: owner.id },
      });
      bumpWorkspaceId = bumpWorkspace.id;
      await prisma.membership.create({
        data: { workspaceId: bumpWorkspaceId, userId: owner.id, role: "OWNER" },
      });
      await fillMembers(bumpWorkspaceId, 5, "bump");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: bumpWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 6,
          compAllPlans: true,
        },
      });

      const capWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-cap`, ownerId: owner.id },
      });
      capWorkspaceId = capWorkspace.id;
      await prisma.membership.create({
        data: { workspaceId: capWorkspaceId, userId: owner.id, role: "OWNER" },
      });
      await fillMembers(capWorkspaceId, 8, "cap");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: capWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 10,
          compAllPlans: true,
        },
      });

      const failWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-fail`, ownerId: owner.id },
      });
      failWorkspaceId = failWorkspace.id;
      await prisma.membership.create({
        data: { workspaceId: failWorkspaceId, userId: owner.id, role: "OWNER" },
      });
      await fillMembers(failWorkspaceId, 5, "fail");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: failWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 6,
          compAllPlans: true,
        },
      });

      const stripeFailWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-stripe-fail`, ownerId: owner.id },
      });
      stripeFailWorkspaceId = stripeFailWorkspace.id;
      await prisma.membership.create({
        data: {
          workspaceId: stripeFailWorkspaceId,
          userId: owner.id,
          role: "OWNER",
        },
      });
      await fillMembers(stripeFailWorkspaceId, 5, "stripe-fail");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: stripeFailWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 6,
          interval: "MONTHLY",
          stripeSubscriptionId: `${stamp}-stripe-fail-sub`,
          compAllPlans: false,
        },
      });

      const dupWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-dup`, ownerId: owner.id },
      });
      dupWorkspaceId = dupWorkspace.id;
      await prisma.membership.create({
        data: { workspaceId: dupWorkspaceId, userId: owner.id, role: "OWNER" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: dupWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 10,
          compAllPlans: true,
        },
      });

      const masterOwner = await makeUser("master-owner");
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-master`, ownerId: masterOwner.id },
      });
      masterWorkspaceId = master.id;
      await prisma.membership.create({
        data: {
          workspaceId: masterWorkspaceId,
          userId: masterOwner.id,
          role: "OWNER",
        },
      });
      const child = await prisma.workspace.create({
        data: { name: `${stamp}-child`, ownerId: masterOwner.id },
      });
      childWorkspaceId = child.id;
      await prisma.membership.create({
        data: {
          workspaceId: childWorkspaceId,
          userId: masterOwner.id,
          role: "OWNER",
        },
      });
      const organization = await prisma.organization.create({
        data: {
          name: `${stamp}-org`,
          masterWorkspaceId,
        },
      });
      organizationId = organization.id;
      await prisma.workspace.update({
        where: { id: masterWorkspaceId },
        data: { organizationId },
      });
      await prisma.workspace.update({
        where: { id: childWorkspaceId },
        data: { organizationId },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: masterWorkspaceId,
          plan: "TEAM",
          status: "ACTIVE",
          seatQuantity: 10,
          stripeSubscriptionId: `${stamp}-sub`,
          currentPeriodEnd: new Date("2027-01-15T18:00:00.000Z"),
          billingCountry: "US",
        },
      });

      const orgAdmin = await makeUser("org-admin");
      orgAdminToken = await makeSession(orgAdmin.id);
      await prisma.membership.create({
        data: {
          workspaceId: masterWorkspaceId,
          userId: orgAdmin.id,
          role: "ADMIN",
        },
      });
      await prisma.membership.create({
        data: {
          workspaceId: childWorkspaceId,
          userId: orgAdmin.id,
          role: "ADMIN",
        },
      });

      const orgMember = await makeUser("org-member");
      orgMemberToken = await makeSession(orgMember.id);
      await prisma.membership.create({
        data: {
          workspaceId: masterWorkspaceId,
          userId: orgMember.id,
          role: "MEMBER",
        },
      });
    });

    after(async () => {
      sessionToken = "";
      failInviteToken = false;
      for (const id of [
        bumpWorkspaceId,
        capWorkspaceId,
        failWorkspaceId,
        stripeFailWorkspaceId,
        dupWorkspaceId,
        childWorkspaceId,
        masterWorkspaceId,
      ]) {
        if (!id) continue;
        await prisma.workspace.delete({ where: { id } }).catch(() => null);
      }
      if (organizationId) {
        await prisma.organization
          .delete({ where: { id: organizationId } })
          .catch(() => null);
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("forced invite failure after validation leaves seats and billing unchanged", async () => {
      sessionToken = ownerToken;
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      const invitee = await makeUser("fail-invitee");
      failInviteToken = true;
      const failed = await inviteMemberAction(
        null,
        form({
          workspaceId: failWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      failInviteToken = false;
      assert.equal(failed.ok, false);
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      assert.equal(after.seatQuantity, before.seatQuantity);
      assert.equal(after.plan, before.plan);
      assert.equal(after.status, before.status);
      const invites = await prisma.invite.count({
        where: { workspaceId: failWorkspaceId, status: "PENDING" },
      });
      assert.equal(invites, 0);
    });

    it("a successful invite bumps seats once and leaves the invite in place", async () => {
      sessionToken = ownerToken;
      const invitee = await makeUser("bump-invitee");
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: bumpWorkspaceId },
      });
      assert.equal(before.seatQuantity, 6);
      const invited = await inviteMemberAction(
        null,
        form({
          workspaceId: bumpWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(invited.ok, true, invited.ok ? "" : invited.error);
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: bumpWorkspaceId },
      });
      assert.equal(after.seatQuantity, 7);
      const invites = await prisma.invite.findMany({
        where: {
          workspaceId: bumpWorkspaceId,
          targetUsername: invitee.username,
          status: "PENDING",
        },
      });
      assert.equal(invites.length, 1);
    });

    it("concurrent invites at cap-1 keep one invite and never exceed the cap", async () => {
      sessionToken = ownerToken;
      const first = await makeUser("cap-a");
      const second = await makeUser("cap-b");
      const reserved =
        (await prisma.membership.count({ where: { workspaceId: capWorkspaceId } })) +
        (await prisma.invite.count({
          where: {
            workspaceId: capWorkspaceId,
            status: "PENDING",
            expiresAt: { gt: new Date() },
          },
        }));
      assert.equal(reserved, 9);

      const [one, two] = await Promise.all([
        inviteMemberAction(
          null,
          form({
            workspaceId: capWorkspaceId,
            target: first.username,
            role: "MEMBER",
          }),
        ),
        inviteMemberAction(
          null,
          form({
            workspaceId: capWorkspaceId,
            target: second.username,
            role: "MEMBER",
          }),
        ),
      ]);
      const results = [one, two];
      const wins = results.filter((row) => row.ok);
      const losses = results.filter((row) => !row.ok);
      assert.equal(wins.length, 1);
      assert.equal(losses.length, 1);
      if (!losses[0]?.ok) {
        assert.match(losses[0].error, /10 people|seats|Upgrade/i);
      }
      const pending = await prisma.invite.count({
        where: {
          workspaceId: capWorkspaceId,
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
      });
      assert.equal(pending, 1);
      const members = await prisma.membership.count({
        where: { workspaceId: capWorkspaceId },
      });
      assert.equal(members + pending, 10);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: capWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 10);
    });

    it("forced bump failure after invite rolls the invite back and leaves seats unchanged", async () => {
      sessionToken = ownerToken;
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: stripeFailWorkspaceId },
      });
      const invitee = await makeUser("stripe-fail-invitee");
      const failed = await inviteMemberAction(
        null,
        form({
          workspaceId: stripeFailWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(failed.ok, false);
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: stripeFailWorkspaceId },
      });
      assert.equal(after.seatQuantity, before.seatQuantity);
      const invites = await prisma.invite.count({
        where: { workspaceId: stripeFailWorkspaceId, status: "PENDING" },
      });
      assert.equal(invites, 0);
    });

    it("concurrent duplicate pending invites keep one invite only", async () => {
      sessionToken = ownerToken;
      const invitee = await makeUser("dup-invitee");
      const [one, two] = await Promise.all([
        inviteMemberAction(
          null,
          form({
            workspaceId: dupWorkspaceId,
            target: invitee.username,
            role: "MEMBER",
          }),
        ),
        inviteMemberAction(
          null,
          form({
            workspaceId: dupWorkspaceId,
            target: invitee.username,
            role: "MEMBER",
          }),
        ),
      ]);
      const wins = [one, two].filter((row) => row.ok);
      const losses = [one, two].filter((row) => !row.ok);
      assert.equal(wins.length, 1);
      assert.equal(losses.length, 1);
      if (!losses[0]?.ok) {
        assert.match(losses[0].error, /already pending/i);
      }
      const invites = await prisma.invite.count({
        where: {
          workspaceId: dupWorkspaceId,
          targetUsername: invitee.username,
          status: "PENDING",
        },
      });
      assert.equal(invites, 1);
    });

    it("org admin who does not own the master still gets the payment event; a member is rejected", async () => {
      const adminMemberships = await prisma.membership.findMany({
        where: { userId: (await prisma.user.findFirstOrThrow({
          where: { username: `${stamp}-org-admin` },
        })).id },
        include: { workspace: true },
      });
      const adminIds = paymentCalendarBillingWorkspaceIds({
        memberships: adminMemberships,
        paymentScopeIds: adminMemberships.map((row) => row.workspaceId),
        masterByOrg: new Map([[organizationId, masterWorkspaceId]]),
      });
      assert.deepEqual(adminIds, [masterWorkspaceId]);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: masterWorkspaceId },
      });
      const paymentDate = nextPaymentCalendarDate(billing, "America/Denver");
      assert.ok(paymentDate);

      sessionToken = orgAdminToken;
      const paid = await saveBillingLocationAction(
        null,
        form({
          workspaceId: masterWorkspaceId,
          country: "CA",
          region: "BC",
        }),
      );
      assert.equal(paid.ok, true, paid.ok ? "" : paid.error);
      const afterPay = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: masterWorkspaceId },
      });
      assert.equal(afterPay.billingCountry, "CA");

      const memberMemberships = await prisma.membership.findMany({
        where: {
          userId: (
            await prisma.user.findFirstOrThrow({
              where: { username: `${stamp}-org-member` },
            })
          ).id,
        },
        include: { workspace: true },
      });
      const memberIds = paymentCalendarBillingWorkspaceIds({
        memberships: memberMemberships,
        paymentScopeIds: memberMemberships.map((row) => row.workspaceId),
        masterByOrg: new Map([[organizationId, masterWorkspaceId]]),
      });
      assert.deepEqual(memberIds, []);

      sessionToken = orgMemberToken;
      const rejected = await saveBillingLocationAction(
        null,
        form({
          workspaceId: masterWorkspaceId,
          country: "MX",
          region: "CMX",
        }),
      );
      assert.equal(rejected.ok, false);
      const afterReject = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: masterWorkspaceId },
      });
      assert.equal(afterReject.billingCountry, "CA");
    });

    it("open-link decline is limited to the intended actor", async () => {
      const invite = await prisma.invite.create({
        data: {
          workspaceId: bumpWorkspaceId,
          token: `${stamp}-open-link`,
          role: "MEMBER",
          status: "PENDING",
          invitedById: ownerId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const stranger = await makeUser("open-stranger");
      const strangerToken = await makeSession(stranger.id);
      sessionToken = strangerToken;
      const denied = await declineInviteAction(
        null,
        form({ token: invite.token }),
      );
      assert.equal(denied.ok, false);
      const stillPending = await prisma.invite.findUniqueOrThrow({
        where: { id: invite.id },
      });
      assert.equal(stillPending.status, "PENDING");

      const intended = await makeUser("open-intended");
      const intendedToken = await makeSession(intended.id);
      await prisma.notification.create({
        data: {
          userId: intended.id,
          type: "WORKSPACE_INVITE",
          title: "Invite",
          body: "Join",
          meta: JSON.stringify({ token: invite.token }),
        },
      });
      sessionToken = intendedToken;
      const declined = await declineInviteAction(
        null,
        form({ token: invite.token }),
      );
      assert.equal(declined.ok, true, declined.ok ? "" : declined.error);
      const after = await prisma.invite.findUniqueOrThrow({
        where: { id: invite.id },
      });
      assert.equal(after.status, "DECLINED");
    });

    it("decline after accept does not flip an accepted invite", async () => {
      sessionToken = ownerToken;
      const invitee = await makeUser("decline-after-accept");
      const invited = await inviteMemberAction(
        null,
        form({
          workspaceId: bumpWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(invited.ok, true, invited.ok ? "" : invited.error);
      const invite = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId: bumpWorkspaceId,
          targetUsername: invitee.username,
        },
      });
      const token = await makeSession(invitee.id);
      sessionToken = token;
      await acceptInviteAction(null, form({ token: invite.token })).catch(
        (err: unknown) => {
          const digest =
            err && typeof err === "object" && "digest" in err
              ? String((err as { digest?: string }).digest ?? "")
              : "";
          if (!digest.startsWith("NEXT_REDIRECT")) throw err;
        },
      );
      const accepted = await prisma.invite.findUniqueOrThrow({
        where: { id: invite.id },
      });
      assert.equal(accepted.status, "ACCEPTED");
      const declined = await declineInviteAction(
        null,
        form({ token: invite.token }),
      );
      assert.equal(declined.ok, false);
      const after = await prisma.invite.findUniqueOrThrow({
        where: { id: invite.id },
      });
      assert.equal(after.status, "ACCEPTED");
    });
  },
);
