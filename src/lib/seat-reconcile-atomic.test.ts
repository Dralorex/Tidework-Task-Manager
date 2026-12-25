import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";

let sessionToken = "";
let failNextStripeWrite = false;

type MockItem = { id: string; subscription: string; price: string };
type MockPrice = { id: string; unit_amount: number; metadata: Record<string, string> };

const stripeState = {
  products: [] as Array<{ id: string; active: boolean; metadata: Record<string, string>; tax_code: string }>,
  prices: new Map<string, MockPrice>(),
  items: new Map<string, MockItem>(),
  subscriptions: new Map<string, { id: string; metadata: Record<string, string> }>(),
  createdItemCount: 0,
  createdPriceCount: 0,
};

function resetStripe() {
  stripeState.products = [];
  stripeState.prices.clear();
  stripeState.items.clear();
  stripeState.subscriptions.clear();
  stripeState.createdItemCount = 0;
  stripeState.createdPriceCount = 0;
  failNextStripeWrite = false;
}

const stripeMock = {
  products: {
    list: async () => ({ data: stripeState.products }),
    create: async (data: { name: string; metadata: Record<string, string>; tax_code: string }) => {
      const product = {
        id: `prod_${stripeState.products.length + 1}`,
        active: true,
        metadata: data.metadata,
        tax_code: data.tax_code,
      };
      stripeState.products.push(product);
      return product;
    },
    update: async (id: string, data: { tax_code?: string }) => {
      const product = stripeState.products.find((row) => row.id === id);
      if (product && data.tax_code) product.tax_code = data.tax_code;
      return product;
    },
  },
  prices: {
    create: async (data: {
      unit_amount: number;
      metadata: Record<string, string>;
    }) => {
      if (failNextStripeWrite) {
        failNextStripeWrite = false;
        throw new Error("forced Stripe failure");
      }
      stripeState.createdPriceCount += 1;
      const price = {
        id: `price_${stripeState.createdPriceCount}`,
        unit_amount: data.unit_amount,
        metadata: data.metadata,
      };
      stripeState.prices.set(price.id, price);
      return price;
    },
  },
  subscriptionItems: {
    create: async (data: { subscription: string; price: string }) => {
      stripeState.createdItemCount += 1;
      const item = {
        id: `si_${stripeState.createdItemCount}`,
        subscription: data.subscription,
        price: data.price,
      };
      stripeState.items.set(item.id, item);
      return item;
    },
    update: async (id: string, data: { price: string }) => {
      const item = stripeState.items.get(id);
      if (!item) throw new Error(`missing seat item ${id}`);
      item.price = data.price;
      return item;
    },
    del: async (id: string) => {
      stripeState.items.delete(id);
      return { id, deleted: true };
    },
  },
  subscriptions: {
    update: async (id: string, data: { metadata: Record<string, string> }) => {
      const current = stripeState.subscriptions.get(id) ?? { id, metadata: {} };
      current.metadata = data.metadata;
      stripeState.subscriptions.set(id, current);
      return current;
    },
  },
};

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

mock.module("@/lib/stripe", {
  namedExports: {
    getStripe: () => stripeMock,
    isStripeConfigured: () => true,
    getStripeWebhookSecret: () => null,
  },
});

import { prisma } from "./db";

const skipDb = !canSeedTestDatabase();
const stamp = `r8p1-${Date.now()}`;

type InviteMemberAction =
  typeof import("../app/actions/workspaces").inviteMemberAction;
type Reconcile = typeof import("./billing-sync").reconcileSubscriptionSeatsToDb;

let inviteMemberAction: InviteMemberAction;
let reconcileSubscriptionSeatsToDb: Reconcile;

let ownerToken = "";
let capWorkspaceId = "";
let reconcileWorkspaceId = "";
let failWorkspaceId = "";
let dupWorkspaceId = "";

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

function stripeSeats(subscriptionId: string) {
  return Number(stripeState.subscriptions.get(subscriptionId)?.metadata.seats ?? "0");
}

function seatItemsFor(subscriptionId: string) {
  return [...stripeState.items.values()].filter(
    (item) => item.subscription === subscriptionId,
  );
}

describe(
  "atomic Stripe seat reconcile",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      resetStripe();
      ({ inviteMemberAction } = await import("../app/actions/workspaces"));
      ({ reconcileSubscriptionSeatsToDb } = await import("./billing-sync"));

      const owner = await makeUser("owner");
      ownerToken = await makeSession(owner.id);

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
          interval: "MONTHLY",
          seatQuantity: 9,
          stripeSubscriptionId: `${stamp}-cap-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-cap-sub`, {
        id: `${stamp}-cap-sub`,
        metadata: { seats: "9" },
      });

      const reconcileWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-recon`, ownerId: owner.id },
      });
      reconcileWorkspaceId = reconcileWorkspace.id;
      await prisma.membership.create({
        data: {
          workspaceId: reconcileWorkspaceId,
          userId: owner.id,
          role: "OWNER",
        },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: reconcileWorkspaceId,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 8,
          stripeSubscriptionId: `${stamp}-recon-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-recon-sub`, {
        id: `${stamp}-recon-sub`,
        metadata: { seats: "5" },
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
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: `${stamp}-fail-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-fail-sub`, {
        id: `${stamp}-fail-sub`,
        metadata: { seats: "6" },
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
          interval: "MONTHLY",
          seatQuantity: 10,
          stripeSubscriptionId: `${stamp}-dup-sub`,
          compAllPlans: false,
        },
      });
    });

    after(async () => {
      sessionToken = "";
      for (const id of [
        capWorkspaceId,
        reconcileWorkspaceId,
        failWorkspaceId,
        dupWorkspaceId,
      ]) {
        if (id) await prisma.workspace.delete({ where: { id } }).catch(() => null);
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("concurrent invites at cap-1 keep one invite, DB seats=cap, Stripe seats=cap, one seat item", async () => {
      sessionToken = ownerToken;
      const first = await makeUser("cap-a");
      const second = await makeUser("cap-b");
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
      const wins = [one, two].filter((row) => row.ok);
      const losses = [one, two].filter((row) => !row.ok);
      assert.equal(wins.length, 1);
      assert.equal(losses.length, 1);
      const pending = await prisma.invite.count({
        where: {
          workspaceId: capWorkspaceId,
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
      });
      assert.equal(pending, 1);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: capWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 10);
      assert.equal(stripeSeats(`${stamp}-cap-sub`), 10);
      assert.equal(seatItemsFor(`${stamp}-cap-sub`).length, 1);
      assert.ok(billing.stripeSeatItemId);
    });

    it("concurrent reconciles leave Stripe equal to DB with no duplicate seat items", async () => {
      await Promise.all([
        reconcileSubscriptionSeatsToDb(reconcileWorkspaceId),
        reconcileSubscriptionSeatsToDb(reconcileWorkspaceId),
      ]);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 8);
      assert.equal(stripeSeats(`${stamp}-recon-sub`), 8);
      assert.equal(seatItemsFor(`${stamp}-recon-sub`).length, 1);
      assert.equal(stripeState.createdItemCount >= 1, true);
    });

    it("forced Stripe failure surfaces the error, retry converges, and does not double-charge", async () => {
      sessionToken = ownerToken;
      const invitee = await makeUser("fail-invitee");
      failNextStripeWrite = true;
      const failed = await inviteMemberAction(
        null,
        form({
          workspaceId: failWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(failed.ok, false);
      if (!failed.ok) {
        assert.match(failed.error, /forced Stripe failure|Could not add a billed seat/i);
      }
      const afterFail = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      assert.equal(afterFail.seatQuantity, 6);
      assert.equal(
        await prisma.invite.count({
          where: { workspaceId: failWorkspaceId, status: "PENDING" },
        }),
        0,
      );

      const retry = await inviteMemberAction(
        null,
        form({
          workspaceId: failWorkspaceId,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(retry.ok, true);
      const afterRetry = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      assert.equal(afterRetry.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-fail-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-fail-sub`).length, 1);
    });

    it("duplicate pending concurrent invites keep one invite only", async () => {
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
  },
);
