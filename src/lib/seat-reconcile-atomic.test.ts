import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import { quoteBillingChange } from "./billing-quote";
import { PLANS, seatPortionCents } from "./plans";

let sessionToken = "";
const sessionStore = new AsyncLocalStorage<string>();
let failNextStripeWrite = false;
let stripeWritesDown = false;
let failAfter: "update" | "meta" | "create" | null = null;
let failRetrieveTransient = false;

type MockItem = {
  id: string;
  subscription: string;
  price: string;
  quantity: number;
  deleted?: boolean;
};
type MockPrice = {
  id: string;
  unit_amount: number;
  active: boolean;
  product: string;
  recurring: { interval: string };
  metadata: Record<string, string>;
};

const idempotency = new Map<string, { params: string; result: unknown }>();

function replay<T>(key: string | undefined, params: unknown, run: () => T): T {
  if (!key) return run();
  const encoded = JSON.stringify(params);
  const prior = idempotency.get(key);
  if (prior) {
    if (prior.params !== encoded) {
      throw new Error("Keys for idempotent requests can only be used with the same parameters.");
    }
    return prior.result as T;
  }
  const result = run();
  idempotency.set(key, { params: encoded, result });
  return result;
}

const stripeState = {
  products: [] as Array<{ id: string; active: boolean; metadata: Record<string, string>; tax_code: string }>,
  prices: new Map<string, MockPrice>(),
  items: new Map<string, MockItem>(),
  subscriptions: new Map<
    string,
    {
      id: string;
      metadata: Record<string, string>;
      couponId?: string | null;
      customer?: string;
      status?: string;
    }
  >(),
  coupons: new Map<
    string,
    { id: string; percent_off: number; duration: string; metadata: Record<string, string> }
  >(),
  createdItemCount: 0,
  createdPriceCount: 0,
  createdCouponCount: 0,
  archivedPriceCount: 0,
  /** Every subscription item change: how Stripe was told to bill it, and by how much. */
  itemChanges: [] as Array<{ behavior: string; monthlyDeltaCents: number }>,
};

/** Every checkout page Stripe was asked to open. */
const checkoutSessions: Array<{
  line_items?: Array<{ quantity: number; price_data?: { unit_amount: number } }>;
}> = [];

const itemCents = (item?: { price: string; quantity: number }) =>
  item ? (stripeState.prices.get(item.price)?.unit_amount ?? 0) * item.quantity : 0;

function noteItemChange(data: unknown, before: number, after: number) {
  stripeState.itemChanges.push({
    behavior:
      (data as { proration_behavior?: string } | undefined)?.proration_behavior ??
      "create_prorations",
    monthlyDeltaCents: after - before,
  });
}

function resetStripe() {
  stripeState.itemChanges = [];
  stripeState.products = [];
  stripeState.prices.clear();
  stripeState.items.clear();
  stripeState.subscriptions.clear();
  stripeState.coupons.clear();
  stripeState.createdItemCount = 0;
  stripeState.createdPriceCount = 0;
  stripeState.createdCouponCount = 0;
  stripeState.archivedPriceCount = 0;
  idempotency.clear();
  failNextStripeWrite = false;
  stripeWritesDown = false;
  failAfter = null;
  failRetrieveTransient = false;
}

const stripeMock = {
  customers: {
    create: async () => ({ id: `cus_${randomSessionToken()}` }),
    retrieve: async (id: string) => ({ id }),
  },
  checkout: {
    sessions: {
      create: async (data: (typeof checkoutSessions)[number]) => {
        checkoutSessions.push(data);
        return { id: `cs_${checkoutSessions.length}`, url: "https://checkout.test/pay" };
      },
      // Pages stay open until a test marks them paid, or they are expired.
      list: async (opts: { customer: string; status: string }) => ({
        data: checkoutSessions.flatMap((row, i) => {
          const page = row as unknown as {
            customer?: string;
            status?: string;
            metadata?: Record<string, string>;
          };
          return page.customer === opts.customer && (page.status ?? "open") === opts.status
            ? [{ id: `cs_${i + 1}`, metadata: page.metadata }]
            : [];
        }),
      }),
      expire: async (id: string) => {
        const page = checkoutSessions[Number(id.slice(3)) - 1] as unknown as { status?: string };
        if (page.status === "complete") throw new Error("Only open sessions can expire.");
        page.status = "expired";
        return { id };
      },
    },
  },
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
    list: async (opts?: { product?: string; active?: boolean }) => ({
      data: [...stripeState.prices.values()].filter(
        (price) =>
          (!opts?.product || price.product === opts.product) &&
          (opts?.active == null || price.active === opts.active),
      ),
    }),
    create: async (
      data: {
        unit_amount: number;
        product: string;
        recurring: { interval: string };
        metadata: Record<string, string>;
      },
      opts?: { idempotencyKey?: string },
    ) => {
      if (stripeWritesDown) throw new Error("Stripe is down");
      if (failNextStripeWrite) {
        failNextStripeWrite = false;
        throw new Error("forced Stripe failure");
      }
      return replay(opts?.idempotencyKey, data, () => {
        stripeState.createdPriceCount += 1;
        const price = {
          id: `price_${stripeState.createdPriceCount}`,
          unit_amount: data.unit_amount,
          active: true,
          product: data.product,
          recurring: data.recurring,
          metadata: data.metadata,
        };
        stripeState.prices.set(price.id, price);
        return price;
      });
    },
    retrieve: async (id: string) => {
      const price = stripeState.prices.get(id);
      if (!price) throw new Error(`missing price ${id}`);
      return price;
    },
    update: async (id: string, data: { active?: boolean }) => {
      const price = stripeState.prices.get(id);
      if (!price) throw new Error(`missing price ${id}`);
      if (data.active === false && price.active) {
        price.active = false;
        stripeState.archivedPriceCount += 1;
      }
      return price;
    },
  },
  subscriptionItems: {
    create: async (
      data: { subscription: string; price: string; quantity?: number },
      opts?: { idempotencyKey?: string },
    ) => {
      const item = replay(opts?.idempotencyKey, data, () => {
        stripeState.createdItemCount += 1;
        const created = {
          id: `si_${stripeState.createdItemCount}`,
          subscription: data.subscription,
          price: data.price,
          quantity: data.quantity ?? 0,
        };
        stripeState.items.set(created.id, created);
        noteItemChange(data, 0, itemCents(created));
        return created;
      });
      if (failAfter === "create") {
        failAfter = null;
        throw new Error("forced Stripe failure after item create");
      }
      return item;
    },
    retrieve: async (id: string) => {
      if (failRetrieveTransient) {
        failRetrieveTransient = false;
        throw new Error("transient retrieve failure");
      }
      const item = stripeState.items.get(id);
      if (!item || item.deleted) throw new Error(`missing seat item ${id}`);
      return item;
    },
    list: async (opts?: { subscription?: string }) => ({
      data: [...stripeState.items.values()].filter(
        (item) =>
          !item.deleted &&
          (!opts?.subscription || item.subscription === opts.subscription),
      ),
    }),
    update: async (
      id: string,
      data: { price: string; quantity?: number },
      opts?: { idempotencyKey?: string },
    ) => {
      const item = replay(opts?.idempotencyKey, { id, ...data }, () => {
        const current = stripeState.items.get(id);
        if (!current || current.deleted) throw new Error(`missing seat item ${id}`);
        const before = itemCents(current);
        current.price = data.price;
        if (data.quantity != null) current.quantity = data.quantity;
        noteItemChange(data, before, itemCents(current));
        return current;
      });
      if (failAfter === "update") {
        failAfter = null;
        throw new Error("forced Stripe failure after item update");
      }
      return item;
    },
    del: async (id: string, _data?: unknown, opts?: { idempotencyKey?: string }) => {
      return replay(opts?.idempotencyKey, { id }, () => {
        const item = stripeState.items.get(id);
        if (item) noteItemChange(_data, itemCents(item), 0);
        if (item) item.deleted = true;
        stripeState.items.delete(id);
        return { id, deleted: true };
      });
    },
  },
  subscriptions: {
    retrieve: async (id: string) => {
      const current = stripeState.subscriptions.get(id) ?? { id, metadata: {} };
      return {
        ...current,
        status: current.status ?? "active",
        items: {
          data: [...stripeState.items.values()].filter(
            (item) => !item.deleted && item.subscription === id,
          ),
        },
      };
    },
    list: async (opts?: { customer?: string; status?: string; limit?: number }) => ({
      data: [...stripeState.subscriptions.values()]
        .filter((row) => !opts?.customer || row.customer === opts.customer)
        .map((row) => ({
          ...row,
          status: row.status ?? "active",
        })),
    }),
    cancel: async (id: string, _data?: unknown, opts?: { idempotencyKey?: string }) => {
      return replay(opts?.idempotencyKey, { id }, () => {
        stripeState.subscriptions.delete(id);
        return { id, status: "canceled" };
      });
    },
    update: async (
      id: string,
      data: {
        metadata?: Record<string, string>;
        discounts?: Array<{ coupon: string }>;
      },
      opts?: { idempotencyKey?: string },
    ) => {
      const current = replay(opts?.idempotencyKey, { id, ...data }, () => {
        const row = stripeState.subscriptions.get(id) ?? { id, metadata: {} };
        if (data.metadata) row.metadata = data.metadata;
        if (data.discounts?.[0]?.coupon) row.couponId = data.discounts[0].coupon;
        stripeState.subscriptions.set(id, row);
        return row;
      });
      if (failAfter === "meta") {
        failAfter = null;
        throw new Error("forced Stripe failure after metadata");
      }
      return current;
    },
  },
  coupons: {
    create: async (
      data: {
        percent_off: number;
        duration: string;
        duration_in_months?: number;
        metadata: Record<string, string>;
      },
      opts?: { idempotencyKey?: string },
    ) => {
      if (stripeWritesDown) throw new Error("Stripe is down");
      if (failNextStripeWrite) {
        failNextStripeWrite = false;
        throw new Error("forced Stripe failure");
      }
      return replay(opts?.idempotencyKey, data, () => {
        stripeState.createdCouponCount += 1;
        const coupon = {
          id: `co_${stripeState.createdCouponCount}`,
          percent_off: data.percent_off,
          duration: data.duration,
          metadata: data.metadata,
        };
        stripeState.coupons.set(coupon.id, coupon);
        return coupon;
      });
    },
  },
};

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) => {
        const token = sessionStore.getStore() ?? sessionToken;
        return name === "rowgon_session" && token ? { value: token } : undefined;
      },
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
type AcceptInviteAction =
  typeof import("../app/actions/workspaces").acceptInviteAction;
type Reconcile = typeof import("./billing-sync").reconcileSubscriptionSeatsToDb;
type ApplyChange = typeof import("./billing-sync").applySubscriptionChange;
type BumpSeats = typeof import("./billing-sync").bumpSubscriptionSeats;
type CompensateBump = typeof import("./billing-sync").compensateSeatBump;
type RecordBump = typeof import("./billing-sync").recordSeatBump;
type ApplyDue = typeof import("./billing-sync").applyDueBillingChanges;
type SyncWebhook = typeof import("./billing-sync").syncSubscriptionToWorkspace;
type RetryOutbox = typeof import("./billing-sync").retryPendingSeatSyncs;
type Serialize = typeof import("./billing-sync").withBillingSeatSerialization;
type CheckoutDone = typeof import("./billing-sync").handleCheckoutCompleted;

let inviteMemberAction: InviteMemberAction;
let acceptInviteAction: AcceptInviteAction;
let reconcileSubscriptionSeatsToDb: Reconcile;
let applySubscriptionChange: ApplyChange;
let bumpSubscriptionSeats: BumpSeats;
let compensateSeatBump: CompensateBump;
let recordSeatBump: RecordBump;
let applyDueBillingChanges: ApplyDue;
let syncSubscriptionToWorkspace: SyncWebhook;
let retryPendingSeatSyncs: RetryOutbox;
let withBillingSeatSerialization: Serialize;
let handleCheckoutCompleted: CheckoutDone;
let runSeatRenewalStub: typeof import("./cron-handlers").runSeatRenewalStub;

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
      ({ inviteMemberAction, acceptInviteAction } = await import(
        "../app/actions/workspaces"
      ));
      ({
        reconcileSubscriptionSeatsToDb,
        applySubscriptionChange,
        bumpSubscriptionSeats,
        compensateSeatBump,
        recordSeatBump,
        applyDueBillingChanges,
        syncSubscriptionToWorkspace,
        retryPendingSeatSyncs,
        withBillingSeatSerialization,
      } = await import("./billing-sync"));
      ({ handleCheckoutCompleted } = await import("./billing-sync"));
      ({ runSeatRenewalStub } = await import("./cron-handlers"));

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
      await prisma.workspace.deleteMany({
        where: { name: { startsWith: stamp } },
      });
      for (const id of [
        capWorkspaceId,
        reconcileWorkspaceId,
        failWorkspaceId,
        dupWorkspaceId,
      ]) {
        if (id) await prisma.workspace.delete({ where: { id } }).catch(() => null);
      }
      await prisma.user.deleteMany({
        where: {
          OR: [{ username: { startsWith: stamp } }, { deletedUsername: { startsWith: stamp } }],
        },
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

    it("non-master org invite bumps master seats and sibling invites at org cap keep one invite", async () => {
      const owner = await makeUser("org-owner");
      const ownerSession = await makeSession(owner.id);
      sessionToken = ownerSession;
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-org-master`, ownerId: owner.id },
      });
      const childA = await prisma.workspace.create({
        data: { name: `${stamp}-org-a`, ownerId: owner.id },
      });
      const childB = await prisma.workspace.create({
        data: { name: `${stamp}-org-b`, ownerId: owner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: master.id, userId: owner.id, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: childA.id, userId: owner.id, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: childB.id, userId: owner.id, role: "OWNER" },
      });
      const organization = await prisma.organization.create({
        data: { name: `${stamp}-org`, masterWorkspaceId: master.id },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: [master.id, childA.id, childB.id] } },
        data: { organizationId: organization.id },
      });
      await fillMembers(master.id, 5, "org-fill");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: master.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: `${stamp}-org-sub`,
          compAllPlans: false,
        },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: childA.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-org-sub`, {
        id: `${stamp}-org-sub`,
        metadata: { seats: "6" },
      });
      const childBillingBefore = await prisma.workspaceBilling.findUnique({
        where: { workspaceId: childA.id },
      });
      const invitee = await makeUser("org-invitee");
      const bumped = await inviteMemberAction(
        null,
        form({
          workspaceId: childA.id,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(bumped.ok, true, bumped.ok ? "" : bumped.error);
      const masterBilling = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      assert.equal(masterBilling.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-org-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-org-sub`).length, 1);
      const childBillingAfter = await prisma.workspaceBilling.findUnique({
        where: { workspaceId: childA.id },
      });
      assert.ok(childBillingBefore);
      assert.ok(childBillingAfter);
      assert.equal(childBillingAfter.seatQuantity, childBillingBefore.seatQuantity);
      assert.equal(childBillingAfter.stripeSubscriptionId, childBillingBefore.stripeSubscriptionId);

      await prisma.workspaceBilling.update({
        where: { workspaceId: master.id },
        data: { seatQuantity: 10 },
      });
      await prisma.invite.deleteMany({ where: { workspaceId: childA.id } });
      await fillMembers(childB.id, 3, "org-cap");
      const first = await makeUser("sib-a");
      const second = await makeUser("sib-b");
      const [one, two] = await Promise.all([
        inviteMemberAction(
          null,
          form({ workspaceId: childA.id, target: first.username, role: "MEMBER" }),
        ),
        inviteMemberAction(
          null,
          form({ workspaceId: childB.id, target: second.username, role: "MEMBER" }),
        ),
      ]);
      const wins = [one, two].filter((row) => row.ok);
      assert.equal(wins.length, 1);
      const pending = await prisma.invite.count({
        where: {
          workspaceId: { in: [childA.id, childB.id] },
          status: "PENDING",
        },
      });
      assert.equal(pending, 1);

      await prisma.workspace.deleteMany({
        where: { id: { in: [childA.id, childB.id, master.id] } },
      });
      await prisma.organization.delete({ where: { id: organization.id } });
    });

    it("seat cycles and delete-readd keep Stripe aligned and never store a deleted item", async () => {
      const cycleId = reconcileWorkspaceId;
      const sub = `${stamp}-recon-sub`;
      for (const seats of [6, 7, 6, 7]) {
        await prisma.workspaceBilling.update({
          where: { workspaceId: cycleId },
          data: { seatQuantity: seats },
        });
        await reconcileSubscriptionSeatsToDb(cycleId);
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: cycleId },
        });
        assert.equal(billing.seatQuantity, seats);
        assert.equal(stripeSeats(sub), seats);
        const pricesAfter = stripeState.createdPriceCount;
        await reconcileSubscriptionSeatsToDb(cycleId);
        assert.equal(stripeState.createdPriceCount, pricesAfter);
        if (seats > 5) {
          assert.equal(seatItemsFor(sub).length, 1);
          assert.equal(billing.stripeSeatItemId, seatItemsFor(sub)[0]?.id);
        }
      }
      for (const seats of [5, 7, 5, 7]) {
        await prisma.workspaceBilling.update({
          where: { workspaceId: cycleId },
          data: { seatQuantity: seats },
        });
        await reconcileSubscriptionSeatsToDb(cycleId);
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: cycleId },
        });
        assert.equal(stripeSeats(sub), seats);
        if (seats <= 5) {
          assert.equal(billing.stripeSeatItemId, null);
          assert.equal(seatItemsFor(sub).length, 0);
        } else {
          assert.ok(billing.stripeSeatItemId);
          assert.equal(seatItemsFor(sub).some((item) => item.id === billing.stripeSeatItemId), true);
        }
      }
    });

    it("interval change at the same seat count succeeds without an idempotency wedge", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: { seatQuantity: 7, interval: "MONTHLY" },
      });
      await reconcileSubscriptionSeatsToDb(reconcileWorkspaceId);
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: { interval: "YEARLY" },
      });
      await reconcileSubscriptionSeatsToDb(reconcileWorkspaceId);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      assert.equal(billing.interval, "YEARLY");
      assert.equal(stripeSeats(`${stamp}-recon-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-recon-sub`).length, 1);
    });

    it("concurrent plan-change and reconcile create exactly one seat item", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: failWorkspaceId },
        data: {
          plan: "TEAM",
          seatQuantity: 7,
          stripeSeatItemId: null,
          stripeBaseItemId: null,
          stripeSubscriptionId: `${stamp}-fail-sub`,
          interval: "MONTHLY",
        },
      });
      for (const item of seatItemsFor(`${stamp}-fail-sub`)) {
        stripeState.items.delete(item.id);
      }
      await Promise.all([
        applySubscriptionChange({
          workspaceId: failWorkspaceId,
          nextPlan: "TEAM",
          nextSeats: 8,
        }),
        reconcileSubscriptionSeatsToDb(failWorkspaceId),
      ]);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      const items = seatItemsFor(`${stamp}-fail-sub`);
      const seatItems = items.filter((item) =>
        Boolean(stripeState.prices.get(item.price)?.metadata.seats),
      );
      assert.equal(seatItems.length, 1);
      assert.ok(billing.stripeSeatItemId);
      assert.ok(billing.stripeBaseItemId);
      assert.equal(items.some((item) => item.id === billing.stripeSeatItemId), true);
      assert.equal(items.some((item) => item.id === billing.stripeBaseItemId), true);
      assert.equal(billing.seatQuantity, 8);
      assert.equal(stripeSeats(`${stamp}-fail-sub`), 8);
    });

    it("Stripe failure after item update or metadata surfaces and retry converges", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 7, compAllPlans: false },
      });
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const beforeItems = stripeState.createdItemCount;
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 8 },
      });
      failAfter = "update";
      await assert.rejects(
        () => reconcileSubscriptionSeatsToDb(dupWorkspaceId),
        /forced Stripe failure after item update/,
      );
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 8);
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, 1);
      assert.equal(stripeState.createdItemCount, beforeItems);

      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 9 },
      });
      failAfter = "meta";
      await assert.rejects(
        () => reconcileSubscriptionSeatsToDb(dupWorkspaceId),
        /forced Stripe failure after metadata/,
      );
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 9);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 9);
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, 1);
    });

    it("Stripe failure after item create surfaces and retry keeps one item", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: {
          seatQuantity: 8,
          stripeSeatItemId: null,
          stripeBaseItemId: null,
          compAllPlans: false,
        },
      });
      for (const item of seatItemsFor(`${stamp}-dup-sub`)) {
        stripeState.items.delete(item.id);
      }
      failAfter = "create";
      await assert.rejects(
        () => reconcileSubscriptionSeatsToDb(dupWorkspaceId),
        /forced Stripe failure after item create/,
      );
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 8);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 8);
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, 1);
      assert.ok(billing.stripeSeatItemId);
    });

    it("concurrent accepts at cap never exceed seats", async () => {
      sessionToken = ownerToken;
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-accept-cap`, ownerId: (await prisma.workspace.findUniqueOrThrow({ where: { id: capWorkspaceId } })).ownerId },
      });
      const ownerId = workspace.ownerId;
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 8, "accept-fill");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 10,
          compAllPlans: true,
        },
      });
      const one = await makeUser("accept-a");
      const two = await makeUser("accept-b");
      const inviteA = await prisma.invite.create({
        data: {
          workspaceId: workspace.id,
          invitedById: ownerId,
          targetUsername: one.username,
          role: "MEMBER",
          token: `${stamp}-accept-a`,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      const inviteB = await prisma.invite.create({
        data: {
          workspaceId: workspace.id,
          invitedById: ownerId,
          targetUsername: two.username,
          role: "MEMBER",
          token: `${stamp}-accept-b`,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      const tokenA = await makeSession(one.id);
      const tokenB = await makeSession(two.id);
      const results = await Promise.all(
        [
          sessionStore.run(tokenA, () =>
            acceptInviteAction(null, form({ token: inviteA.token })).then(
              (row) => row,
              (err: unknown) => {
                if (
                  err instanceof Error &&
                  String((err as Error & { digest?: string }).digest ?? "").startsWith(
                    "NEXT_REDIRECT",
                  )
                ) {
                  return { ok: true as const };
                }
                throw err;
              },
            ),
          ),
          sessionStore.run(tokenB, () =>
            acceptInviteAction(null, form({ token: inviteB.token })).then(
              (row) => row,
              (err: unknown) => {
                if (
                  err instanceof Error &&
                  String((err as Error & { digest?: string }).digest ?? "").startsWith(
                    "NEXT_REDIRECT",
                  )
                ) {
                  return { ok: true as const };
                }
                throw err;
              },
            ),
          ),
        ],
      );
      const members = await prisma.membership.count({
        where: { workspaceId: workspace.id },
      });
      assert.equal(members, 10);
      assert.equal(results.filter((row) => row.ok).length, 1);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, members);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("concurrent bumps to 6 and 7 finish at 7 in DB and Stripe", async () => {
      const workspace = await prisma.workspace.create({
        data: {
          name: `${stamp}-bump67`,
          ownerId: (await prisma.workspace.findUniqueOrThrow({ where: { id: capWorkspaceId } })).ownerId,
        },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: `${stamp}-bump67-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-bump67-sub`, {
        id: `${stamp}-bump67-sub`,
        metadata: { seats: "5" },
      });
      await Promise.all([
        bumpSubscriptionSeats(workspace.id, 6),
        bumpSubscriptionSeats(workspace.id, 7),
      ]);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-bump67-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-bump67-sub`).length, 1);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("nested bump and compensate use separate keys and leave Stripe matching DB", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: { seatQuantity: 6, interval: "MONTHLY" },
      });
      await reconcileSubscriptionSeatsToDb(reconcileWorkspaceId);
      await withBillingSeatSerialization(reconcileWorkspaceId, async () => {
        await bumpSubscriptionSeats(reconcileWorkspaceId, 7);
        const bumpId = await recordSeatBump({
          workspaceId: reconcileWorkspaceId,
          amount: 1,
        });
        assert.ok(bumpId);
        await prisma.workspaceBilling.update({
          where: { workspaceId: reconcileWorkspaceId },
          data: { seatQuantity: 7 },
        });
        await compensateSeatBump(bumpId!);
      });
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 6);
      assert.equal(stripeSeats(`${stamp}-recon-sub`), 6);
      assert.equal(seatItemsFor(`${stamp}-recon-sub`).length, 1);
    });

    it("transient retrieve error does not create a second seat item", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 7 },
      });
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const before = seatItemsFor(`${stamp}-dup-sub`).length;
      failRetrieveTransient = true;
      await assert.rejects(
        () => reconcileSubscriptionSeatsToDb(dupWorkspaceId),
        /transient retrieve failure/,
      );
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, before);
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, 1);
    });

    it("due seat drop and a concurrent bump do not clobber the final seats", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: failWorkspaceId },
        data: {
          plan: "FREE",
          seatQuantity: 8,
          pendingSeatQuantity: 6,
          pendingEffectiveAt: new Date(Date.now() - 1000),
          interval: "MONTHLY",
          stripeSubscriptionId: `${stamp}-fail-sub`,
        },
      });
      await reconcileSubscriptionSeatsToDb(failWorkspaceId);
      await Promise.all([
        applyDueBillingChanges(),
        bumpSubscriptionSeats(failWorkspaceId, 9),
      ]);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      assert.equal(stripeSeats(`${stamp}-fail-sub`), billing.seatQuantity);
      assert.equal(seatItemsFor(`${stamp}-fail-sub`).length, 1);
      assert.equal(billing.pendingSeatQuantity, null);
      assert.equal(billing.seatQuantity, 9);
      assert.equal(stripeSeats(`${stamp}-fail-sub`), 9);
      const dueItem = seatItemsFor(`${stamp}-fail-sub`)[0];
      assert.equal(dueItem?.quantity, 1);
      const duePrice = stripeState.prices.get(dueItem!.price);
      assert.equal(duePrice?.unit_amount, 1000);
    });

    it("webhook lowers DB seats to Stripe truth", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: { seatQuantity: 8, plan: "FREE", interval: "MONTHLY" },
      });
      await syncSubscriptionToWorkspace({
        id: `${stamp}-recon-sub`,
        status: "active",
        metadata: {
          workspaceId: reconcileWorkspaceId,
          plan: "FREE",
          seats: "6",
        },
        items: { data: [] },
        cancel_at_period_end: false,
      } as never);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 6);
    });

    it("double compensation decrements a bump once", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 8 },
      });
      const bumpId = await recordSeatBump({
        workspaceId: dupWorkspaceId,
        amount: 1,
      });
      assert.ok(bumpId);
      await compensateSeatBump(bumpId!);
      await compensateSeatBump(bumpId!);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-dup-sub`).length, 1);
    });

    it("compensation does not decrement a bump that never committed", async () => {
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      await compensateSeatBump("missing-bump");
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(after.seatQuantity, before.seatQuantity);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), before.seatQuantity);
    });

    it("post-commit reconcile failure retries to the same DB and Stripe seats", async () => {
      sessionToken = ownerToken;
      const workspace = await prisma.workspace.create({
        data: {
          name: `${stamp}-accept-retry`,
          ownerId: (await prisma.workspace.findUniqueOrThrow({ where: { id: capWorkspaceId } })).ownerId,
        },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: workspace.ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 5, "retry-fill");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: `${stamp}-retry-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-retry-sub`, {
        id: `${stamp}-retry-sub`,
        metadata: { seats: "6" },
      });
      await reconcileSubscriptionSeatsToDb(workspace.id);
      const invitee = await makeUser("retry-accept");
      const invite = await prisma.invite.create({
        data: {
          workspaceId: workspace.id,
          invitedById: workspace.ownerId,
          targetUsername: invitee.username,
          role: "MEMBER",
          token: `${stamp}-retry-token`,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      const token = await makeSession(invitee.id);
      failAfter = "meta";
      const first = await sessionStore.run(token, () =>
        acceptInviteAction(null, form({ token: invite.token })).then(
          (row) => row,
          (err: unknown) => {
            if (
              err instanceof Error &&
              String((err as Error & { digest?: string }).digest ?? "").startsWith(
                "NEXT_REDIRECT",
              )
            ) {
              return { ok: true as const };
            }
            throw err;
          },
        ),
      );
      assert.equal(first.ok, false);
      const mid = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(mid.seatQuantity, 7);
      const retry = await sessionStore.run(token, () =>
        acceptInviteAction(null, form({ token: invite.token })).then(
          (row) => row,
          (err: unknown) => {
            if (
              err instanceof Error &&
              String((err as Error & { digest?: string }).digest ?? "").startsWith(
                "NEXT_REDIRECT",
              )
            ) {
              return { ok: true as const };
            }
            throw err;
          },
        ),
      );
      assert.equal(retry.ok, true);
      await retryPendingSeatSyncs();
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-retry-sub`), 7);
      assert.equal(seatItemsFor(`${stamp}-retry-sub`).length, 1);
      assert.equal(
        await prisma.membership.count({ where: { workspaceId: workspace.id } }),
        7,
      );
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("Business and Enterprise webhooks ignore base price as seats and cancel resets", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      for (const plan of ["BUSINESS", "ENTERPRISE"] as const) {
        const workspace = await prisma.workspace.create({
          data: { name: `${stamp}-${plan}-hook`, ownerId: owner.ownerId },
        });
        const sub = `${stamp}-${plan}-hook-sub`;
        await prisma.workspaceBilling.create({
          data: {
            workspaceId: workspace.id,
            plan,
            status: "ACTIVE",
            interval: "MONTHLY",
            seatQuantity: 5,
            stripeSubscriptionId: sub,
            stripeBaseItemId: `${sub}-base`,
            compAllPlans: false,
          },
        });
        const baseAmount = plan === "BUSINESS" ? 3000 : 8000;
        await syncSubscriptionToWorkspace({
          id: sub,
          status: "active",
          metadata: { workspaceId: workspace.id, plan, seats: "5" },
          items: {
            data: [
              {
                id: `${sub}-base`,
                quantity: 1,
                price: {
                  unit_amount: baseAmount,
                  recurring: { interval: "month" },
                },
              },
            ],
          },
          cancel_at_period_end: false,
        } as never);
        let billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: workspace.id },
        });
        assert.equal(billing.seatQuantity, 5);
        assert.equal(billing.seatQuantity <= 5, true);

        await prisma.workspaceBilling.update({
          where: { workspaceId: workspace.id },
          data: { seatQuantity: 8, stripeSeatItemId: `${sub}-seat` },
        });
        await syncSubscriptionToWorkspace({
          id: sub,
          status: "active",
          metadata: { workspaceId: workspace.id, plan, seats: "8" },
          items: {
            data: [
              {
                id: `${sub}-base`,
                quantity: 1,
                price: {
                  unit_amount: baseAmount,
                  recurring: { interval: "month" },
                },
              },
              {
                id: `${sub}-seat`,
                quantity: 1,
                price: {
                  unit_amount: 750,
                  recurring: { interval: "month" },
                },
              },
            ],
          },
          cancel_at_period_end: false,
        } as never);
        billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: workspace.id },
        });
        assert.equal(billing.seatQuantity, 8);
        assert.equal(billing.stripeSeatItemId, `${sub}-seat`);

        await syncSubscriptionToWorkspace({
          id: sub,
          status: "canceled",
          metadata: { workspaceId: workspace.id, plan, seats: "8" },
          items: {
            data: [
              {
                id: `${sub}-base`,
                quantity: 1,
                price: {
                  unit_amount: baseAmount,
                  recurring: { interval: "month" },
                },
              },
            ],
          },
          cancel_at_period_end: false,
        } as never);
        billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: workspace.id },
        });
        assert.equal(billing.seatQuantity, 5);
        await prisma.workspace.delete({ where: { id: workspace.id } });
      }
    });

    it("compensation reconcile failure retries without a second decrement", async () => {
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: 8 },
      });
      await reconcileSubscriptionSeatsToDb(dupWorkspaceId);
      const bumpId = await recordSeatBump({
        workspaceId: dupWorkspaceId,
        amount: 1,
      });
      failNextStripeWrite = true;
      await assert.rejects(() => compensateSeatBump(bumpId!), /forced Stripe failure/);
      let billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 7);
      await retryPendingSeatSyncs();
      await compensateSeatBump(bumpId!);
      billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(`${stamp}-dup-sub`), 7);
      const item = seatItemsFor(`${stamp}-dup-sub`)[0];
      assert.equal(item?.quantity, 1);
      assert.equal(stripeState.prices.get(item!.price)?.unit_amount, 500);
    });

    it("org same person on two siblings uses one seat and already-member accept does not bump", async () => {
      sessionToken = ownerToken;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-org2-master`, ownerId: owner.ownerId },
      });
      const childA = await prisma.workspace.create({
        data: { name: `${stamp}-org2-a`, ownerId: owner.ownerId },
      });
      const childB = await prisma.workspace.create({
        data: { name: `${stamp}-org2-b`, ownerId: owner.ownerId },
      });
      for (const workspace of [master, childA, childB]) {
        await prisma.membership.create({
          data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
        });
      }
      const organization = await prisma.organization.create({
        data: { name: `${stamp}-org2`, masterWorkspaceId: master.id },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: [master.id, childA.id, childB.id] } },
        data: { organizationId: organization.id },
      });
      await fillMembers(master.id, 4, "org2-fill");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: master.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: `${stamp}-org2-sub`,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-org2-sub`, {
        id: `${stamp}-org2-sub`,
        metadata: { seats: "6" },
      });
      const invitee = await makeUser("org2-same");
      const first = await inviteMemberAction(
        null,
        form({ workspaceId: childA.id, target: invitee.username, role: "MEMBER" }),
      );
      const second = await inviteMemberAction(
        null,
        form({ workspaceId: childB.id, target: invitee.username, role: "MEMBER" }),
      );
      assert.equal(first.ok, true, first.ok ? "" : first.error);
      assert.equal(second.ok, true, second.ok ? "" : second.error);
      let billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      assert.equal(billing.seatQuantity, 6);
      const token = await makeSession(invitee.id);
      const inviteA = await prisma.invite.findFirstOrThrow({
        where: { workspaceId: childA.id, targetUsername: invitee.username },
      });
      await sessionStore.run(token, () =>
        acceptInviteAction(null, form({ token: inviteA.token })).then(
          (row) => row,
          (err: unknown) => {
            if (
              err instanceof Error &&
              String((err as Error & { digest?: string }).digest ?? "").startsWith(
                "NEXT_REDIRECT",
              )
            ) {
              return { ok: true as const };
            }
            throw err;
          },
        ),
      );
      const inviteB = await prisma.invite.findFirstOrThrow({
        where: { workspaceId: childB.id, targetUsername: invitee.username },
      });
      await sessionStore.run(token, () =>
        acceptInviteAction(null, form({ token: inviteB.token })).then(
          (row) => row,
          (err: unknown) => {
            if (
              err instanceof Error &&
              String((err as Error & { digest?: string }).digest ?? "").startsWith(
                "NEXT_REDIRECT",
              )
            ) {
              return { ok: true as const };
            }
            throw err;
          },
        ),
      );
      billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      assert.equal(billing.seatQuantity, 6);
      assert.equal(stripeSeats(`${stamp}-org2-sub`), 6);
      const item = seatItemsFor(`${stamp}-org2-sub`)[0];
      assert.equal(seatItemsFor(`${stamp}-org2-sub`).length, 1);
      assert.equal(item?.quantity, 1);
      assert.equal(stripeState.prices.get(item!.price)?.unit_amount, 250);
      await prisma.workspace.deleteMany({
        where: { id: { in: [childA.id, childB.id, master.id] } },
      });
      await prisma.organization.delete({ where: { id: organization.id } });
    });

    it("a lease older than 60s is stale and the waiter finishes exact", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-lease`, ownerId: owner.ownerId },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: `${stamp}-lease-sub`,
          seatSyncStartedAt: new Date(Date.now() - 61_000),
          seatSyncFence: 1,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-lease-sub`, {
        id: `${stamp}-lease-sub`,
        metadata: { seats: "5" },
      });
      await bumpSubscriptionSeats(workspace.id, 6);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 6);
      assert.equal(stripeSeats(`${stamp}-lease-sub`), 6);
      const item = seatItemsFor(`${stamp}-lease-sub`)[0];
      assert.equal(item?.quantity, 1);
      assert.equal(stripeState.prices.get(item!.price)?.unit_amount, 250);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("crash-after-create orphan seat item is adopted and converges to one item", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-orphan`, ownerId: owner.ownerId },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: `${stamp}-orphan-sub`,
          stripeSeatItemId: null,
          compAllPlans: false,
        },
      });
      stripeState.subscriptions.set(`${stamp}-orphan-sub`, {
        id: `${stamp}-orphan-sub`,
        metadata: { seats: "5" },
      });
      const orphanPrice = {
        id: "price_orphan",
        unit_amount: 250,
        active: true,
        product: "prod_pending",
        recurring: { interval: "month" },
        metadata: { seats: "6" },
      };
      stripeState.prices.set(orphanPrice.id, orphanPrice);
      stripeState.createdItemCount += 1;
      stripeState.items.set("si_orphan", {
        id: "si_orphan",
        subscription: `${stamp}-orphan-sub`,
        price: orphanPrice.id,
        quantity: 1,
      });
      await reconcileSubscriptionSeatsToDb(workspace.id);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(seatItemsFor(`${stamp}-orphan-sub`).length, 1);
      assert.equal(billing.stripeSeatItemId, seatItemsFor(`${stamp}-orphan-sub`)[0]?.id);
      assert.equal(stripeSeats(`${stamp}-orphan-sub`), 6);
      const item = seatItemsFor(`${stamp}-orphan-sub`)[0];
      assert.equal(item?.quantity, 1);
      assert.equal(stripeState.prices.get(item!.price)?.unit_amount, 250);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("FREE reconcile with no subscription is a no-op", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-free-noop`, ownerId: owner.ownerId },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 5,
          compAllPlans: false,
        },
      });
      await reconcileSubscriptionSeatsToDb(workspace.id);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 5);
      assert.equal(billing.stripeSubscriptionId, null);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("compensating one bump leaves a prior bump untouched", async () => {
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      const first = await recordSeatBump({
        workspaceId: dupWorkspaceId,
        amount: 1,
      });
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: before.seatQuantity + 1 },
      });
      const second = await recordSeatBump({
        workspaceId: dupWorkspaceId,
        amount: 1,
      });
      await prisma.workspaceBilling.update({
        where: { workspaceId: dupWorkspaceId },
        data: { seatQuantity: before.seatQuantity + 2 },
      });
      assert.ok(first && second);
      await compensateSeatBump(second!);
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: dupWorkspaceId },
      });
      assert.equal(after.seatQuantity, before.seatQuantity + 1);
      const prior = await prisma.seatBump.findUniqueOrThrow({
        where: { id: first! },
      });
      assert.equal(prior.compensatedAt, null);
      await compensateSeatBump(first!);
    });

    it("child owner without master membership cannot change master billing", async () => {
      const { applyWorkspaceBillingAction } = await import(
        "../app/actions/billing"
      );
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-bill-master`, ownerId: owner.ownerId },
      });
      const childOwner = await makeUser("child-owner");
      const child = await prisma.workspace.create({
        data: { name: `${stamp}-bill-child`, ownerId: childOwner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: master.id, userId: owner.ownerId, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: child.id, userId: childOwner.id, role: "OWNER" },
      });
      const organization = await prisma.organization.create({
        data: { name: `${stamp}-bill-org`, masterWorkspaceId: master.id },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: [master.id, child.id] } },
        data: { organizationId: organization.id },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: master.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: `${stamp}-bill-sub`,
        },
      });
      const token = await makeSession(childOwner.id);
      const result = await sessionStore.run(token, () =>
        applyWorkspaceBillingAction(
          null,
          form({
            workspaceId: child.id,
            plan: "BUSINESS",
            seats: "5",
            taxUse: "business",
          }),
        ),
      );
      assert.equal(result.ok, false);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      assert.equal(billing.plan, "TEAM");
      const preview = await sessionStore.run(token, () =>
        import("../app/actions/billing").then(({ previewBillingChangeAction }) =>
          previewBillingChangeAction({
            workspaceId: child.id,
            plan: "BUSINESS",
            seats: 5,
            country: "US",
            region: "CO",
          }),
        ),
      );
      assert.equal(preview.ok, false);
      await prisma.workspace.deleteMany({
        where: { id: { in: [child.id, master.id] } },
      });
      await prisma.organization.delete({ where: { id: organization.id } });
    });

    it("invite rollback compensation leaves a prior bump untouched", async () => {
      sessionToken = ownerToken;
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      const prior = await recordSeatBump({
        workspaceId: failWorkspaceId,
        amount: 1,
      });
      assert.ok(prior);
      await prisma.workspaceBilling.update({
        where: { workspaceId: failWorkspaceId },
        data: { seatQuantity: before.seatQuantity + 1 },
      });
      const invitee = await makeUser("rollback-invitee");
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
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: failWorkspaceId },
      });
      const priorRow = await prisma.seatBump.findUniqueOrThrow({
        where: { id: prior! },
      });
      assert.equal(priorRow.compensatedAt, null);
      assert.equal(after.seatQuantity, before.seatQuantity + 1);
    });

    it("FREE seat-only upgrade to TEAM creates a base item and keeps the seat item", async () => {
      const workspace = await prisma.workspace.create({
        data: {
          name: `${stamp}-free-team`,
          ownerId: (await prisma.workspace.findUniqueOrThrow({
            where: { id: reconcileWorkspaceId },
            select: { ownerId: true },
          })).ownerId,
        },
      });
      await prisma.membership.create({
        data: {
          workspaceId: workspace.id,
          userId: workspace.ownerId,
          role: "OWNER",
        },
      });
      const sub = `${stamp}-free-team-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "7" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          stripeSubscriptionId: sub,
        },
      });
      await bumpSubscriptionSeats(workspace.id, 7);
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.ok(before.stripeSeatItemId);
      const seatIdBefore = before.stripeSeatItemId;
      await applySubscriptionChange({
        workspaceId: workspace.id,
        nextPlan: "TEAM",
        nextSeats: 7,
      });
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      const items = seatItemsFor(sub);
      assert.ok(billing.stripeBaseItemId);
      assert.ok(billing.stripeSeatItemId);
      assert.equal(billing.stripeSeatItemId, seatIdBefore);
      assert.notEqual(billing.stripeBaseItemId, billing.stripeSeatItemId);
      assert.equal(items.some((item) => item.id === billing.stripeBaseItemId), true);
      assert.equal(items.some((item) => item.id === billing.stripeSeatItemId), true);
      const seatItem = items.find((item) => item.id === billing.stripeSeatItemId);
      const seatPrice = stripeState.prices.get(seatItem!.price);
      const baseItem = items.find((item) => item.id === billing.stripeBaseItemId);
      const basePrice = stripeState.prices.get(baseItem!.price);
      assert.equal(seatItem?.quantity, 1);
      assert.equal(seatPrice?.unit_amount, 500);
      assert.equal(baseItem?.quantity, 1);
      assert.equal(basePrice?.unit_amount, 1200);
      assert.equal(basePrice?.metadata.plan, "TEAM");
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(sub), 7);
    });

    it("TEAM drop to 5 seats deletes the seat item and keeps the base item", async () => {
      const billingBefore = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: {
          plan: "TEAM",
          seatQuantity: 7,
        },
      });
      await bumpSubscriptionSeats(reconcileWorkspaceId, 7);
      await prisma.workspaceBilling.update({
        where: { workspaceId: reconcileWorkspaceId },
        data: {
          pendingSeatQuantity: 5,
          pendingEffectiveAt: new Date(Date.now() - 1000),
        },
      });
      await applyDueBillingChanges();
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: reconcileWorkspaceId },
      });
      assert.equal(billing.seatQuantity, 5);
      assert.equal(billing.stripeSeatItemId, null);
      assert.ok(billing.stripeBaseItemId);
      assert.equal(
        seatItemsFor(billingBefore.stripeSubscriptionId!).some(
          (item) => item.id === billing.stripeBaseItemId,
        ),
        true,
      );
      assert.equal(seatItemsFor(billingBefore.stripeSubscriptionId!).filter((item) => {
        const price = stripeState.prices.get(item.price);
        return Boolean(price?.metadata.seats);
      }).length, 0);
    });

    it("fence fails closed outside the billing lock", async () => {
      const { fenceCurrentSeatOp } = await import("./billing-sync");
      await assert.rejects(
        () => fenceCurrentSeatOp(reconcileWorkspaceId),
        /missing its billing lock/,
      );
    });

    it("one bad due row does not block the next due row", async () => {
      const ownerId = (
        await prisma.workspace.findUniqueOrThrow({
          where: { id: reconcileWorkspaceId },
          select: { ownerId: true },
        })
      ).ownerId;
      const bad = await prisma.workspace.create({
        data: { name: `${stamp}-due-bad`, ownerId },
      });
      const good = await prisma.workspace.create({
        data: { name: `${stamp}-due-good`, ownerId },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: bad.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          pendingSeatQuantity: 6,
          pendingEffectiveAt: new Date(Date.now() - 1000),
          stripeSubscriptionId: null,
        },
      });
      const goodSub = `${stamp}-due-good-sub`;
      stripeState.subscriptions.set(goodSub, { id: goodSub, metadata: {} });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: good.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          pendingSeatQuantity: 6,
          pendingEffectiveAt: new Date(Date.now() - 1000),
          stripeSubscriptionId: goodSub,
        },
      });
      const errors: unknown[] = [];
      const originalError = console.error;
      console.error = (...args: unknown[]) => {
        errors.push(args);
        originalError(...args);
      };
      try {
        await applyDueBillingChanges();
      } finally {
        console.error = originalError;
      }
      assert.equal(
        errors.some((entry) =>
          Array.isArray(entry)
            ? String(entry[0] ?? "").includes("[billing:due]")
            : String(entry).includes("[billing:due]"),
        ),
        true,
      );
      const goodBilling = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: good.id },
      });
      assert.equal(goodBilling.pendingSeatQuantity, null);
      assert.equal(goodBilling.seatQuantity, 6);
      const badBilling = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: bad.id },
      });
      assert.equal(badBilling.pendingSeatQuantity, 6);
      assert.equal(badBilling.seatQuantity, 7);
    });

    it("retry with a different intent is not poisoned by the prior fingerprint", async () => {
      const workspace = await prisma.workspace.create({
        data: {
          name: `${stamp}-intent`,
          ownerId: (
            await prisma.workspace.findUniqueOrThrow({
              where: { id: reconcileWorkspaceId },
              select: { ownerId: true },
            })
          ).ownerId,
        },
      });
      const sub = `${stamp}-intent-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "6" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: sub,
        },
      });
      failAfter = "create";
      await assert.rejects(() =>
        applySubscriptionChange({
          workspaceId: workspace.id,
          nextPlan: "TEAM",
          nextSeats: 7,
        }),
      );
      await applySubscriptionChange({
        workspaceId: workspace.id,
        nextPlan: "BUSINESS",
        nextSeats: 7,
      });
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.plan, "BUSINESS");
      assert.equal(billing.seatQuantity, 7);
    });

    it("link invite at cap is rejected on accept and expiry releases a reserved invite", async () => {
      sessionToken = ownerToken;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-link-cap`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 4, "link-cap");
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
        },
      });
      const created = await inviteMemberAction(
        null,
        form({ workspaceId: workspace.id, target: "", role: "MEMBER" }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const link = await prisma.invite.findFirstOrThrow({
        where: { workspaceId: workspace.id, status: "PENDING" },
      });
      const joiner = await makeUser("link-joiner");
      const joinerToken = await makeSession(joiner.id);
      sessionToken = joinerToken;
      const accepted = await acceptInviteAction(
        null,
        form({ token: link.token }),
      ).catch((err: unknown) => {
        const digest =
          err && typeof err === "object" && "digest" in err
            ? String((err as { digest?: string }).digest ?? "")
            : "";
        if (digest.startsWith("NEXT_REDIRECT")) return { ok: true as const };
        throw err;
      });
      assert.equal(accepted.ok, false);

      const reservedUser = await makeUser("expiry-target");
      sessionToken = ownerToken;
      const reserved = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: reservedUser.username,
          role: "MEMBER",
        }),
      );
      assert.equal(reserved.ok, false);

      await prisma.workspaceBilling.update({
        where: { workspaceId: workspace.id },
        data: { seatQuantity: 6 },
      });
      const pendingUser = await makeUser("expiry-ok");
      const invited = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: pendingUser.username,
          role: "MEMBER",
        }),
      );
      assert.equal(invited.ok, true, invited.ok ? "" : invited.error);
      const pending = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId: workspace.id,
          targetUsername: pendingUser.username,
        },
      });
      await prisma.invite.update({
        where: { id: pending.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const { expirePendingInvites } = await import("./invite-expiry");
      await expirePendingInvites();
      const expired = await prisma.invite.findUniqueOrThrow({
        where: { id: pending.id },
      });
      assert.equal(expired.status, "EXPIRED");
      const after = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      // The owner set 6. The expired invite added nothing, so 6 stays.
      assert.equal(after.seatQuantity, 6);
    });

    it("preview and apply use the same org master entitlements", async () => {
      const masterOwner = await makeUser("org-bill-owner");
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-org-master`, ownerId: masterOwner.id },
      });
      const child = await prisma.workspace.create({
        data: { name: `${stamp}-org-child`, ownerId: masterOwner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: master.id, userId: masterOwner.id, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: child.id, userId: masterOwner.id, role: "OWNER" },
      });
      const organization = await prisma.organization.create({
        data: { name: `${stamp}-bill-apply-org`, masterWorkspaceId: master.id },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: [master.id, child.id] } },
        data: { organizationId: organization.id },
      });
      const sub = `${stamp}-org-bill-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "5" } });
      // A live TEAM subscription halfway through its month.
      const half = 15 * 24 * 60 * 60 * 1000;
      stripeState.prices.set("price_live_team", {
        id: "price_live_team",
        unit_amount: PLANS.TEAM.baseMonthlyCents,
        active: true,
        product: "prod_live_team",
        recurring: { interval: "month" },
        metadata: { plan: "TEAM" },
      });
      stripeState.items.set("si_live_base", {
        id: "si_live_base",
        subscription: sub,
        price: "price_live_team",
        quantity: 1,
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: master.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: sub,
          stripeBaseItemId: "si_live_base",
          currentPeriodStart: new Date(Date.now() - half),
          currentPeriodEnd: new Date(Date.now() + half),
        },
      });
      const token = await makeSession(masterOwner.id);
      const preview = await sessionStore.run(token, () =>
        import("../app/actions/billing").then(({ previewBillingChangeAction }) =>
          previewBillingChangeAction({
            workspaceId: child.id,
            plan: "BUSINESS",
            seats: 10,
            country: "US",
            region: "CO",
          }),
        ),
      );
      assert.equal(preview.ok, true, preview.ok ? "" : preview.error);
      const previewDue = preview.ok ? preview.dueTodayCents : -1;
      const previewNext = preview.ok ? preview.nextRenewalCents : -1;
      // A live subscription: the screen must not say this is charged today.
      assert.equal(preview.ok && preview.billedNow, false);
      const masterBilling = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      const quote = quoteBillingChange({
        currentPlan: "TEAM",
        currentSeats: 5,
        nextPlan: "BUSINESS",
        nextSeats: 10,
        periodStart: masterBilling.currentPeriodStart,
        periodEnd: masterBilling.currentPeriodEnd,
      });
      // The quote is recomputed a moment later, so allow one cent of clock drift.
      assert.ok(Math.abs(previewDue - quote.dueTodayCents) <= 1);
      assert.equal(previewNext, quote.nextRenewalCents);
      stripeState.itemChanges = [];
      const { applyWorkspaceBillingAction } = await import(
        "../app/actions/billing"
      );
      const applied = await sessionStore.run(token, () =>
        applyWorkspaceBillingAction(
          null,
          form({
            workspaceId: child.id,
            plan: "BUSINESS",
            seats: "10",
            taxUse: "business",
          }),
        ),
      );
      assert.equal(applied.ok, true, applied.ok ? "" : applied.error);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: master.id },
      });
      assert.equal(billing.plan, "BUSINESS");
      assert.equal(billing.seatQuantity, 10);

      // What Stripe was told to charge for this change. Every item change is
      // prorated (billed on the next invoice), so half a month of the increase
      // is the amount the preview showed.
      assert.ok(stripeState.itemChanges.length > 0);
      assert.deepEqual(
        [...new Set(stripeState.itemChanges.map((change) => change.behavior))],
        ["create_prorations"],
      );
      const increase = stripeState.itemChanges.reduce(
        (sum, change) => sum + change.monthlyDeltaCents,
        0,
      );
      assert.ok(increase > 0);
      assert.ok(
        Math.abs(previewDue - increase / 2) <= 1,
        `previewed ${previewDue}, Stripe will charge ${increase / 2}`,
      );

      assert.equal(billing.stripeSubscriptionId, sub);
      const items = [...stripeState.items.values()].filter(
        (item) => !item.deleted && item.subscription === sub,
      );
      const baseItem = items.find((item) => item.id === billing.stripeBaseItemId);
      const basePrice = baseItem ? stripeState.prices.get(baseItem.price) : undefined;
      assert.equal(basePrice?.unit_amount, PLANS.BUSINESS.baseMonthlyCents);
      assert.equal(basePrice?.metadata.plan, "BUSINESS");
      assert.equal(items.reduce((sum, item) => sum + itemCents(item), 0), previewNext);
      await prisma.workspace.deleteMany({
        where: { id: { in: [child.id, master.id] } },
      });
      await prisma.organization.delete({ where: { id: organization.id } });
    });

    it("revoked forever comp is denied on apply", async () => {
      const owner = await makeUser("comp-owner");
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-comp-revoke`, ownerId: owner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          compAllPlans: true,
        },
      });
      const token = await makeSession(owner.id);
      const original = prisma.workspaceBilling.findUnique.bind(
        prisma.workspaceBilling,
      );
      prisma.workspaceBilling.findUnique = (async (
        args: Parameters<typeof original>[0],
      ) => {
        const row = await original(args);
        const select = args && "select" in args ? args.select : null;
        const reRead =
          Boolean(select) &&
          Boolean(select && "compAllPlans" in select) &&
          !(select && "taxUse" in select);
        if (reRead && row?.compAllPlans) {
          await prisma.workspaceBilling.update({
            where: { workspaceId: workspace.id },
            data: { compAllPlans: false },
          });
          return { ...row, compAllPlans: false };
        }
        return row;
      }) as unknown as typeof prisma.workspaceBilling.findUnique;
      try {
        const { applyWorkspaceBillingAction } = await import(
          "../app/actions/billing"
        );
        const applied = await sessionStore.run(token, () =>
          applyWorkspaceBillingAction(
            null,
            form({
              workspaceId: workspace.id,
              plan: "BUSINESS",
              seats: "5",
              taxUse: "business",
            }),
          ),
        );
        assert.equal(applied.ok, false);
        if (!applied.ok) {
          assert.match(applied.error, /no longer covered by a plan code/);
        }
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: workspace.id },
        });
        assert.equal(billing.plan, "TEAM");
      } finally {
        prisma.workspaceBilling.findUnique = original;
      }
    });

    it("lets an org master admin manage billing and rejects a workspace admin", async () => {
      const masterOwner = await makeUser("bill-master-owner");
      const masterAdmin = await makeUser("bill-master-admin");
      const childOwner = await makeUser("bill-child-owner");
      const childAdmin = await makeUser("bill-child-admin");
      const master = await prisma.workspace.create({
        data: { name: `${stamp}-bill-master`, ownerId: masterOwner.id },
      });
      const child = await prisma.workspace.create({
        data: { name: `${stamp}-bill-child`, ownerId: childOwner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: master.id, userId: masterOwner.id, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: master.id, userId: masterAdmin.id, role: "ADMIN" },
      });
      await prisma.membership.create({
        data: { workspaceId: child.id, userId: childOwner.id, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: child.id, userId: childAdmin.id, role: "ADMIN" },
      });
      const organization = await prisma.organization.create({
        data: { name: `${stamp}-bill-admin-org`, masterWorkspaceId: master.id },
      });
      await prisma.workspace.updateMany({
        where: { id: { in: [master.id, child.id] } },
        data: { organizationId: organization.id },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: master.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
        },
      });
      const { previewBillingChangeAction } = await import(
        "../app/actions/billing"
      );
      const masterAdminToken = await makeSession(masterAdmin.id);
      const allowed = await sessionStore.run(masterAdminToken, () =>
        previewBillingChangeAction({
          workspaceId: master.id,
          plan: "TEAM",
          seats: 5,
          country: "US",
          region: "CO",
        }),
      );
      assert.equal(allowed.ok, true, allowed.ok ? "" : allowed.error);
      const childAdminToken = await makeSession(childAdmin.id);
      const denied = await sessionStore.run(childAdminToken, () =>
        previewBillingChangeAction({
          workspaceId: child.id,
          plan: "TEAM",
          seats: 5,
          country: "US",
          region: "CO",
        }),
      );
      assert.equal(denied.ok, false);
      if (!denied.ok) {
        assert.match(denied.error, /org master admin/);
      }
      await prisma.workspace.deleteMany({
        where: { id: { in: [child.id, master.id] } },
      });
      await prisma.organization.delete({ where: { id: organization.id } });
    });

    it("orphan base and seat items stay distinct after reconcile", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-orphan-base`, ownerId: owner.ownerId },
      });
      const sub = `${stamp}-orphan-base-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "7" } });
      const basePrice = {
        id: "price_orphan_base",
        unit_amount: 1200,
        active: true,
        product: "prod_team",
        recurring: { interval: "month" },
        metadata: { plan: "TEAM" },
      };
      const seatPrice = {
        id: "price_orphan_seat",
        unit_amount: 500,
        active: true,
        product: "prod_pending",
        recurring: { interval: "month" },
        metadata: { seats: "7" },
      };
      stripeState.prices.set(basePrice.id, basePrice);
      stripeState.prices.set(seatPrice.id, seatPrice);
      stripeState.items.set("si_orphan_base", {
        id: "si_orphan_base",
        subscription: sub,
        price: basePrice.id,
        quantity: 1,
      });
      stripeState.items.set("si_orphan_seat", {
        id: "si_orphan_seat",
        subscription: sub,
        price: seatPrice.id,
        quantity: 1,
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          stripeSubscriptionId: sub,
          stripeBaseItemId: null,
          stripeSeatItemId: null,
        },
      });
      await reconcileSubscriptionSeatsToDb(workspace.id);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.stripeSeatItemId, "si_orphan_seat");
      assert.equal(billing.stripeBaseItemId, "si_orphan_base");
      assert.notEqual(billing.stripeSeatItemId, billing.stripeBaseItemId);
      assert.equal(
        seatItemsFor(sub).some((item) => item.id === "si_orphan_base"),
        true,
      );
      assert.equal(stripeSeats(sub), 7);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("FREE due drop to 5 cancels the extra-seat subscription", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-free-due`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      const sub = `${stamp}-free-due-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "6" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          pendingSeatQuantity: 5,
          pendingEffectiveAt: new Date(Date.now() - 1000),
          stripeSubscriptionId: sub,
        },
      });
      await applyDueBillingChanges();
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 5);
      assert.equal(billing.pendingSeatQuantity, null);
      assert.equal(billing.stripeSubscriptionId, null);
      assert.equal(stripeState.subscriptions.has(sub), false);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("stops a billing write that another writer has overtaken", async () => {
      const { fenceCurrentSeatOp } = await import("./billing-sync");
      await withBillingSeatSerialization(reconcileWorkspaceId, async () => {
        await fenceCurrentSeatOp(reconcileWorkspaceId);
        await prisma.workspaceBilling.update({
          where: { workspaceId: reconcileWorkspaceId },
          data: { seatSyncFence: { increment: 1 } },
        });
        await assert.rejects(
          () => fenceCurrentSeatOp(reconcileWorkspaceId),
          /overtaken/,
        );
      });
    });

    it("expiry never lowers bought seats when the invite added none", async () => {
      const cap = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-no-bump`, ownerId: cap.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: cap.ownerId, role: "OWNER" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 4,
        },
      });
      await prisma.invite.create({
        data: {
          workspaceId: workspace.id,
          token: `${stamp}-no-bump`,
          targetUsername: `${stamp}-nobody`,
          role: "MEMBER",
          invitedById: cap.ownerId,
          expiresAt: new Date(Date.now() - 1000),
        },
      });
      const { expirePendingInvites } = await import("./invite-expiry");
      await expirePendingInvites();
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.seatQuantity, 4);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("counts one person invited by name and by email once", async () => {
      const cap = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-one-person`, ownerId: cap.ownerId },
      });
      const person = await prisma.user.create({
        data: {
          username: `${stamp}-twice`,
          email: `${stamp}-twice@example.com`,
          passwordHash: "test-hash",
        },
      });
      for (const [index, target] of [
        { targetUsername: person.username },
        { targetEmail: person.email },
      ].entries()) {
        await prisma.invite.create({
          data: {
            workspaceId: workspace.id,
            token: `${stamp}-twice-${index}`,
            role: "MEMBER",
            invitedById: cap.ownerId,
            expiresAt: new Date(Date.now() + 60_000),
            ...target,
          },
        });
      }
      const { countOrgPendingInvites } = await import("./entitlements");
      assert.equal(await countOrgPendingInvites(workspace.id), 1);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("accept and expiry keep DB and Stripe seats exact below 5", async () => {
      sessionToken = ownerToken;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-below5`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 1, "below5");
      const sub = `${stamp}-below5-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "2" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 2,
          stripeSubscriptionId: sub,
        },
      });
      await bumpSubscriptionSeats(workspace.id, 2);
      const invitee = await makeUser("below5-join");
      const invited = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: invitee.username,
          role: "MEMBER",
        }),
      );
      assert.equal(invited.ok, true, invited.ok ? "" : invited.error);
      const invite = await prisma.invite.findFirstOrThrow({
        where: { workspaceId: workspace.id, targetUsername: invitee.username },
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
      const afterAccept = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      const occupied = await prisma.membership.count({
        where: { workspaceId: workspace.id },
      });
      assert.equal(occupied, 3);
      assert.equal(afterAccept.seatQuantity, 3);
      assert.equal(stripeSeats(sub), 3);

      sessionToken = ownerToken;
      const pendingUser = await makeUser("below5-expire");
      const pendingInvite = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: pendingUser.username,
          role: "MEMBER",
        }),
      );
      assert.equal(pendingInvite.ok, true, pendingInvite.ok ? "" : pendingInvite.error);
      const pending = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId: workspace.id,
          targetUsername: pendingUser.username,
        },
      });
      await prisma.invite.update({
        where: { id: pending.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      assert.equal(stripeSeats(sub), 4);
      const { expirePendingInvites } = await import("./invite-expiry");
      await expirePendingInvites();
      const afterExpiry = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(afterExpiry.seatQuantity, 3);
      assert.equal(stripeSeats(sub), 3);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("replacing a coupon on the same subscription keeps one live coupon", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-coupon-replace`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      const sub = `${stamp}-coupon-replace-sub`;
      stripeState.subscriptions.set(sub, {
        id: sub,
        metadata: { seats: "5", plan: "TEAM" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: sub,
        },
      });
      const { createDiscountCode, replaceExpiredCheckoutCoupon } = await import(
        "./promo-codes"
      );
      const first = await createDiscountCode({
        createdById: owner.ownerId,
        code: `CR1${stamp.slice(-4)}`,
        discountPercent: 10,
        maxRedemptions: 2,
        maxPerUser: 2,
        durationMonths: 1,
        expiresAt: null,
      });
      assert.equal(first.ok, true, first.ok ? "" : first.error);
      if (!first.ok) return;
      const token = await makeSession(owner.ownerId);
      const { redeemPlanCodeAction } = await import("../app/actions/billing");
      const appliedFirst = await sessionStore.run(token, () =>
        redeemPlanCodeAction(
          null,
          form({ workspaceId: workspace.id, code: first.code }),
        ),
      );
      assert.equal(appliedFirst.ok, true, appliedFirst.ok ? "" : appliedFirst.error);
      const afterFirst = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      const firstCoupon = afterFirst.stripeCouponId;
      assert.ok(firstCoupon);
      assert.equal(stripeState.subscriptions.get(sub)?.couponId, firstCoupon);
      const replaced = await replaceExpiredCheckoutCoupon(workspace.id);
      assert.ok(replaced);
      assert.notEqual(replaced, firstCoupon);
      const afterReplace = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(afterReplace.stripeCouponId, replaced);
      assert.equal(afterReplace.stripeSubscriptionId, sub);
      assert.equal(
        stripeState.coupons.get(replaced!)?.percent_off,
        10,
      );
      const replayed = await replaceExpiredCheckoutCoupon(workspace.id);
      assert.ok(replayed);
      const afterReplay = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(afterReplay.stripeCouponId, replayed);
      assert.equal(afterReplay.stripeSubscriptionId, sub);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("username and email invites for the same person reserve one seat", async () => {
      sessionToken = ownerToken;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-sibling-id`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
        },
      });
      const person = await prisma.user.create({
        data: {
          username: `${stamp}-same-person`,
          email: `${stamp}-same@example.com`,
          passwordHash: "test-hash",
        },
      });
      const byUsername = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: person.username,
          role: "MEMBER",
        }),
      );
      assert.equal(byUsername.ok, true, byUsername.ok ? "" : byUsername.error);
      const byEmail = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: person.email!,
          role: "MEMBER",
        }),
      );
      assert.equal(byEmail.ok, false);
      const pending = await prisma.invite.count({
        where: { workspaceId: workspace.id, status: "PENDING" },
      });
      assert.equal(pending, 1);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("a different coupon is not poisoned by the prior coupon key", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const first = await prisma.workspace.create({
        data: { name: `${stamp}-coupon-a`, ownerId: owner.ownerId },
      });
      const second = await prisma.workspace.create({
        data: { name: `${stamp}-coupon-b`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: first.id, userId: owner.ownerId, role: "OWNER" },
      });
      await prisma.membership.create({
        data: { workspaceId: second.id, userId: owner.ownerId, role: "OWNER" },
      });
      const subA = `${stamp}-coupon-a-sub`;
      const subB = `${stamp}-coupon-b-sub`;
      stripeState.subscriptions.set(subA, { id: subA, metadata: { seats: "5" } });
      stripeState.subscriptions.set(subB, { id: subB, metadata: { seats: "5" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: first.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: subA,
        },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: second.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: subB,
        },
      });
      const { createDiscountCode } = await import("./promo-codes");
      const suffix = String(Date.now()).slice(-8);
      const codeA = await createDiscountCode({
        createdById: owner.ownerId,
        code: `CA${suffix}`,
        discountPercent: 10,
        maxRedemptions: 1,
        maxPerUser: 1,
        durationMonths: 1,
        expiresAt: null,
      });
      const codeB = await createDiscountCode({
        createdById: owner.ownerId,
        code: `CB${suffix}`,
        discountPercent: 25,
        maxRedemptions: 1,
        maxPerUser: 1,
        durationMonths: 2,
        expiresAt: null,
      });
      assert.equal(codeA.ok, true, codeA.ok ? "" : codeA.error);
      assert.equal(codeB.ok, true, codeB.ok ? "" : codeB.error);
      if (!codeA.ok || !codeB.ok) return;
      const token = await makeSession(owner.ownerId);
      const { redeemPlanCodeAction } = await import("../app/actions/billing");
      failNextStripeWrite = true;
      const failed = await sessionStore.run(token, () =>
        redeemPlanCodeAction(
          null,
          form({ workspaceId: first.id, code: codeA.code }),
        ),
      );
      assert.equal(failed.ok, false);
      const appliedA = await sessionStore.run(token, () =>
        redeemPlanCodeAction(
          null,
          form({ workspaceId: first.id, code: codeA.code }),
        ),
      );
      assert.equal(appliedA.ok, true, appliedA.ok ? "" : appliedA.error);
      const appliedB = await sessionStore.run(token, () =>
        redeemPlanCodeAction(
          null,
          form({ workspaceId: second.id, code: codeB.code }),
        ),
      );
      assert.equal(appliedB.ok, true, appliedB.ok ? "" : appliedB.error);
      const billingA = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: first.id },
      });
      const billingB = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: second.id },
      });
      assert.equal(billingA.discountPercent, 10);
      assert.equal(billingB.discountPercent, 25);
      assert.ok(billingB.stripeCouponId);
      assert.notEqual(billingA.stripeCouponId, billingB.stripeCouponId);
      assert.equal(
        stripeState.subscriptions.get(subB)?.couponId,
        billingB.stripeCouponId,
      );
      assert.equal(
        stripeState.coupons.get(billingB.stripeCouponId!)?.percent_off,
        25,
      );
      await prisma.workspace.deleteMany({
        where: { id: { in: [first.id, second.id] } },
      });
    });

    it("expiry retries a failed seat release and then frees the seat", async () => {
      sessionToken = ownerToken;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-expiry-retry`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 5, "expiry-retry");
      const sub = `${stamp}-expiry-retry-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "6" } });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 6,
          stripeSubscriptionId: sub,
        },
      });
      await bumpSubscriptionSeats(workspace.id, 6);
      const pendingUser = await makeUser("expiry-retry-user");
      const invited = await inviteMemberAction(
        null,
        form({
          workspaceId: workspace.id,
          target: pendingUser.username,
          role: "MEMBER",
        }),
      );
      assert.equal(invited.ok, true, invited.ok ? "" : invited.error);
      const pending = await prisma.invite.findFirstOrThrow({
        where: {
          workspaceId: workspace.id,
          targetUsername: pendingUser.username,
        },
      });
      await prisma.invite.update({
        where: { id: pending.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      // Both attempts inside the first run fail.
      stripeWritesDown = true;
      const { expirePendingInvites } = await import("./invite-expiry");
      await expirePendingInvites();
      const afterFail = await prisma.invite.findUniqueOrThrow({
        where: { id: pending.id },
      });
      const bump = await prisma.seatBump.findFirst({
        where: { inviteId: pending.id },
      });
      assert.equal(afterFail.status === "PENDING" || bump?.compensatedAt == null, true);
      assert.equal(afterFail.status, "PENDING");
      assert.equal(stripeSeats(sub), 7);
      stripeWritesDown = false;
      await expirePendingInvites();
      const expired = await prisma.invite.findUniqueOrThrow({
        where: { id: pending.id },
      });
      assert.equal(expired.status, "EXPIRED");
      const leftover = await prisma.seatBump.findFirst({
        where: { inviteId: pending.id, compensatedAt: null },
      });
      assert.equal(leftover, null);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      const occupied =
        (await prisma.membership.count({ where: { workspaceId: workspace.id } })) +
        (await prisma.invite.count({
          where: { workspaceId: workspace.id, status: "PENDING" },
        }));
      assert.equal(occupied, 6);
      assert.equal(billing.seatQuantity, 6);
      assert.equal(stripeSeats(sub), 6);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("FREE seat stored in stripeBaseItemId is kept when a stale seat id points elsewhere", async () => {
      failNextStripeWrite = false;
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-free-base-seat`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      await fillMembers(workspace.id, 6, "free-base-seat");
      const sub = `${stamp}-free-base-seat-sub`;
      stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "7" } });
      const seatPrice = {
        id: "price_free_base_seat",
        unit_amount: 500,
        active: true,
        product: "prod_pending",
        recurring: { interval: "month" },
        metadata: { seats: "7" },
      };
      const stalePrice = {
        id: "price_free_stale_seat",
        unit_amount: 500,
        active: true,
        product: "prod_pending",
        recurring: { interval: "month" },
        metadata: { seats: "7" },
      };
      stripeState.prices.set(seatPrice.id, seatPrice);
      stripeState.prices.set(stalePrice.id, stalePrice);
      stripeState.items.set("si_free_real_seat", {
        id: "si_free_real_seat",
        subscription: sub,
        price: seatPrice.id,
        quantity: 1,
      });
      stripeState.items.set("si_free_stale_seat", {
        id: "si_free_stale_seat",
        subscription: sub,
        price: stalePrice.id,
        quantity: 1,
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          stripeSubscriptionId: sub,
          stripeBaseItemId: "si_free_real_seat",
          stripeSeatItemId: "si_free_stale_seat",
        },
      });
      await reconcileSubscriptionSeatsToDb(workspace.id);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      const live = seatItemsFor(sub);
      assert.equal(
        live.some((item) => item.id === "si_free_real_seat"),
        true,
      );
      assert.equal(billing.stripeSeatItemId, "si_free_real_seat");
      assert.equal(billing.stripeBaseItemId, null);
      assert.equal(stripeSeats(sub), 7);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("tax change keeps exact base and seat ids and amounts", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-tax-change`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      const sub = `${stamp}-tax-sub`;
      stripeState.subscriptions.set(sub, {
        id: sub,
        metadata: { seats: "7", plan: "FREE" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          stripeSubscriptionId: sub,
          taxUse: "business",
        },
      });
      await bumpSubscriptionSeats(workspace.id, 7);
      await applySubscriptionChange({
        workspaceId: workspace.id,
        nextPlan: "TEAM",
        nextSeats: 7,
      });
      const before = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.ok(before.stripeBaseItemId);
      assert.ok(before.stripeSeatItemId);
      const { applyWorkspaceBillingAction } = await import(
        "../app/actions/billing"
      );
      const applied = await sessionStore.run(ownerToken, () =>
        applyWorkspaceBillingAction(
          null,
          form({
            workspaceId: workspace.id,
            plan: "TEAM",
            seats: "7",
            taxUse: "personal",
          }),
        ),
      );
      assert.equal(applied.ok, true, applied.ok ? "" : applied.error);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.taxUse, "personal");
      assert.equal(billing.stripeBaseItemId, before.stripeBaseItemId);
      assert.equal(billing.stripeSeatItemId, before.stripeSeatItemId);
      const items = seatItemsFor(sub);
      const baseItem = items.find((item) => item.id === billing.stripeBaseItemId);
      const seatItem = items.find((item) => item.id === billing.stripeSeatItemId);
      const basePrice = stripeState.prices.get(baseItem!.price);
      const seatPrice = stripeState.prices.get(seatItem!.price);
      assert.equal(baseItem?.quantity, 1);
      assert.equal(seatItem?.quantity, 1);
      assert.equal(basePrice?.unit_amount, 1200);
      assert.equal(seatPrice?.unit_amount, 500);
      assert.equal(billing.seatQuantity, 7);
      assert.equal(stripeSeats(sub), 7);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("checkout completion cancels a leftover child subscription", async () => {
      const ownerRow = await prisma.user.findUniqueOrThrow({
        where: {
          id: (
            await prisma.workspace.findUniqueOrThrow({
              where: { id: capWorkspaceId },
            })
          ).ownerId,
        },
      });
      await prisma.user.update({
        where: { id: ownerRow.id },
        data: { stripeCustomerId: `${stamp}-cust` },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-child-sub`, ownerId: ownerRow.id },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: ownerRow.id, role: "OWNER" },
      });
      const keep = `${stamp}-keep-sub`;
      const child = `${stamp}-child-sub`;
      stripeState.subscriptions.set(keep, {
        id: keep,
        customer: `${stamp}-cust`,
        metadata: { workspaceId: workspace.id, seats: "5", plan: "TEAM" },
      });
      stripeState.subscriptions.set(child, {
        id: child,
        customer: `${stamp}-cust`,
        metadata: { workspaceId: workspace.id, seats: "5", plan: "TEAM" },
      });
      const basePrice = {
        id: "price_keep_base",
        unit_amount: 1200,
        active: true,
        product: "prod_team",
        recurring: { interval: "month" },
        metadata: { plan: "TEAM" },
      };
      stripeState.prices.set(basePrice.id, basePrice);
      stripeState.items.set("si_keep_base", {
        id: "si_keep_base",
        subscription: keep,
        price: basePrice.id,
        quantity: 1,
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "TEAM",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
          stripeSubscriptionId: keep,
          stripeBaseItemId: "si_keep_base",
        },
      });
      await handleCheckoutCompleted({
        subscription: keep,
        metadata: { workspaceId: workspace.id, plan: "TEAM", seats: "5" },
      } as never);
      assert.equal(stripeState.subscriptions.has(keep), true);
      assert.equal(stripeState.subscriptions.has(child), false);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.stripeSubscriptionId, keep);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("demoted owner checkout is denied", async () => {
      const owner = await makeUser("demote-owner");
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-demote`, ownerId: owner.id },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 5,
        },
      });
      await prisma.membership.update({
        where: {
          workspaceId_userId: { workspaceId: workspace.id, userId: owner.id },
        },
        data: { role: "MEMBER" },
      });
      const token = await makeSession(owner.id);
      const { startWorkspaceCheckoutAction, applyWorkspaceBillingAction } =
        await import("../app/actions/billing");
      const checkout = await sessionStore.run(token, () =>
        startWorkspaceCheckoutAction(
          null,
          form({
            workspaceId: workspace.id,
            plan: "TEAM",
            interval: "MONTHLY",
          }),
        ),
      );
      assert.equal(checkout.ok, false);
      const applied = await sessionStore.run(token, () =>
        applyWorkspaceBillingAction(
          null,
          form({
            workspaceId: workspace.id,
            plan: "TEAM",
            seats: "5",
            taxUse: "business",
          }),
        ),
      );
      assert.equal(applied.ok, false);
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.plan, "FREE");
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it("rollback after a concurrent taxUse write keeps the later value", async () => {
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: capWorkspaceId },
      });
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-rollback-tax`, ownerId: owner.ownerId },
      });
      await prisma.membership.create({
        data: { workspaceId: workspace.id, userId: owner.ownerId, role: "OWNER" },
      });
      const sub = `${stamp}-rollback-tax-sub`;
      stripeState.subscriptions.set(sub, {
        id: sub,
        metadata: { seats: "7", plan: "FREE" },
      });
      await prisma.workspaceBilling.create({
        data: {
          workspaceId: workspace.id,
          plan: "FREE",
          status: "ACTIVE",
          interval: "MONTHLY",
          seatQuantity: 7,
          stripeSubscriptionId: sub,
          taxUse: "business",
        },
      });
      await bumpSubscriptionSeats(workspace.id, 7);
      await applySubscriptionChange({
        workspaceId: workspace.id,
        nextPlan: "TEAM",
        nextSeats: 7,
      });
      const originalUpdate = stripeMock.subscriptionItems.update;
      stripeMock.subscriptionItems.update = (async (...args: unknown[]) => {
        await prisma.workspaceBilling.update({
          where: { workspaceId: workspace.id },
          // Another writer restores the old tax choice and turns auto-close on.
          data: { taxUse: "business", autoCloseEmptySeats: true },
        });
        throw new Error("forced Stripe failure after concurrent tax write");
      }) as typeof originalUpdate;
      try {
        const { applyWorkspaceBillingAction } = await import(
          "../app/actions/billing"
        );
        const applied = await sessionStore.run(ownerToken, () =>
          applyWorkspaceBillingAction(
            null,
            form({
              workspaceId: workspace.id,
              plan: "TEAM",
              seats: "7",
              taxUse: "personal",
            }),
          ),
        );
        assert.equal(applied.ok, false);
      } finally {
        stripeMock.subscriptionItems.update = originalUpdate;
      }
      const billing = await prisma.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: workspace.id },
      });
      assert.equal(billing.taxUse, "business");
      assert.equal(billing.autoCloseEmptySeats, true);
      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    describe("purchased seats are never wiped", () => {
      let n = 0;
      const day = 24 * 60 * 60 * 1000;

      async function paidWorkspace(opts: {
        plan: "FREE" | "TEAM" | "BUSINESS" | "ENTERPRISE";
        seats: number;
        members: number;
        autoClose?: boolean;
      }) {
        const tag = `cap${(n += 1)}`;
        const owner = await makeUser(`${tag}-owner`);
        const workspace = await prisma.workspace.create({
          data: { name: `${stamp}-${tag}`, ownerId: owner.id },
        });
        await prisma.membership.create({
          data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER" },
        });
        await fillMembers(workspace.id, opts.members - 1, tag);
        const sub = `${stamp}-${tag}-sub`;
        stripeState.subscriptions.set(sub, { id: sub, metadata: { seats: "0" } });
        await prisma.workspaceBilling.create({
          data: {
            workspaceId: workspace.id,
            plan: opts.plan,
            status: "ACTIVE",
            interval: "MONTHLY",
            seatQuantity: opts.seats,
            stripeSubscriptionId: sub,
            autoCloseEmptySeats: opts.autoClose ?? false,
            currentPeriodEnd: new Date(Date.now() + 10 * day),
          },
        });
        await bumpSubscriptionSeats(workspace.id, opts.seats);
        const ownerSession = await makeSession(owner.id);
        return { tag, workspaceId: workspace.id, sub, ownerSession };
      }

      /** DB, Stripe metadata, and the Stripe seat line all say the same quantity. */
      async function expectSeats(workspaceId: string, seats: number, label: string) {
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId },
        });
        assert.equal(billing.seatQuantity, seats, `${label}: DB`);
        const sub = billing.stripeSubscriptionId!;
        assert.equal(stripeSeats(sub), seats, `${label}: Stripe metadata`);
        const item = stripeState.items.get(billing.stripeSeatItemId ?? "");
        assert.ok(item && !item.deleted, `${label}: Stripe seat item`);
        assert.equal(item.subscription, sub);
        assert.equal(item.quantity, 1);
        assert.equal(
          stripeState.prices.get(item.price)?.unit_amount,
          seatPortionCents(seats),
          `${label}: Stripe unit amount`,
        );
      }

      async function invite(
        ws: { workspaceId: string; ownerSession: string },
        suffix: string,
      ) {
        const person = await prisma.user.create({
          data: {
            username: `${stamp}-${suffix}`,
            email: `${stamp}-${suffix}@example.com`,
            passwordHash: "test-hash",
          },
        });
        sessionToken = ws.ownerSession;
        const sent = await inviteMemberAction(
          null,
          form({
            workspaceId: ws.workspaceId,
            target: person.username,
            role: "MEMBER",
          }),
        );
        assert.equal(sent.ok, true, sent.ok ? "" : sent.error);
        const row = await prisma.invite.findFirstOrThrow({
          where: { workspaceId: ws.workspaceId, status: "PENDING" },
          orderBy: { createdAt: "desc" },
        });
        return { ...row, person, session: await makeSession(person.id) };
      }

      type Sent = Awaited<ReturnType<typeof invite>>;

      async function accept(sent: Sent) {
        sessionToken = sent.session;
        await acceptInviteAction(null, form({ token: sent.token })).then(
          (result) => assert.fail(result.ok ? "no redirect" : result.error),
          (err: unknown) => {
            const digest = String((err as { digest?: string }).digest ?? "");
            if (!digest.startsWith("NEXT_REDIRECT")) throw err;
          },
        );
      }

      async function decline(sent: Sent) {
        sessionToken = sent.session;
        const { declineInviteAction } = await import("../app/actions/workspaces");
        const result = await declineInviteAction(null, form({ token: sent.token }));
        assert.equal(result.ok, true, result.ok ? "" : result.error);
      }

      async function expire(sent: Sent) {
        await prisma.invite.update({
          where: { id: sent.id },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        const { expirePendingInvites } = await import("./invite-expiry");
        await expirePendingInvites();
      }

      for (const [plan, bought] of [
        ["TEAM", 20],
        ["BUSINESS", 20],
        ["ENTERPRISE", 20],
        ["FREE", 8],
      ] as const) {
        it(`${plan}: ${bought} bought stays ${bought} after accept, decline, and expiry`, async () => {
          const ws = await paidWorkspace({ plan, seats: bought, members: 2 });
          await expectSeats(ws.workspaceId, bought, "start");
          await accept(await invite(ws, `${ws.tag}-a`));
          await expectSeats(ws.workspaceId, bought, "accept");
          await decline(await invite(ws, `${ws.tag}-d`));
          await expectSeats(ws.workspaceId, bought, "decline");
          await expire(await invite(ws, `${ws.tag}-e`));
          await expectSeats(ws.workspaceId, bought, "expiry");
        });
      }

      for (const [how, release] of [
        ["decline", decline],
        ["expiry", expire],
      ] as const) {
        it(`${how} releases only the seat that invite added`, async () => {
          const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
          const first = await invite(ws, `${ws.tag}-inv1`);
          const second = await invite(ws, `${ws.tag}-inv2`);
          await expectSeats(ws.workspaceId, 8, "two invites added two seats");
          await release(first);
          await expectSeats(ws.workspaceId, 7, "first released");
          await release(second);
          await expectSeats(ws.workspaceId, 6, "back to bought");
        });
      }

      it("leaving and being removed do not lower bought seats", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 20, members: 2 });
        const leaver = await invite(ws, `${ws.tag}-leave`);
        await accept(leaver);
        const removed = await invite(ws, `${ws.tag}-kick`);
        await accept(removed);
        const { leaveWorkspaceAction, kickMemberAction } = await import(
          "../app/actions/workspaces"
        );
        sessionToken = leaver.session;
        const left = await leaveWorkspaceAction(null, form({ workspaceId: ws.workspaceId }));
        assert.equal(left.ok, true);
        sessionToken = ws.ownerSession;
        const kicked = await kickMemberAction(
          null,
          form({ workspaceId: ws.workspaceId, memberUserId: removed.person.id }),
        );
        assert.equal(kicked.ok, true);
        assert.equal(
          await prisma.membership.count({ where: { workspaceId: ws.workspaceId } }),
          2,
        );
        await expectSeats(ws.workspaceId, 20, "after leave and remove");
      });

      it("accept keeps the added seat, even after the member leaves and another invite is declined", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const added = await invite(ws, `${ws.tag}-inv1`);
        await accept(added);
        await expectSeats(ws.workspaceId, 7, "accepted");
        await prisma.membership.deleteMany({
          where: { workspaceId: ws.workspaceId, userId: added.person.id },
        });
        const covered = await invite(ws, `${ws.tag}-inv2`);
        await decline(covered);
        await expectSeats(ws.workspaceId, 7, "unused seat stays with auto-close off");
      });

      it("keeps the seats an owner bought while an invite was open", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const open = await invite(ws, `${ws.tag}-inv1`);
        await expectSeats(ws.workspaceId, 7, "invite added one");
        const { applyWorkspaceBillingAction } = await import("../app/actions/billing");
        const applied = await sessionStore.run(ws.ownerSession, () =>
          applyWorkspaceBillingAction(
            null,
            form({
              workspaceId: ws.workspaceId,
              plan: "TEAM",
              seats: "10",
              taxUse: "business",
              country: "US",
              region: "CO",
            }),
          ),
        );
        assert.equal(applied.ok, true, applied.ok ? "" : applied.error);
        await expectSeats(ws.workspaceId, 10, "owner bought 10");
        await decline(open);
        await expectSeats(ws.workspaceId, 10, "decline after purchase");
      });

      it("auto-close lowers seats only through its schedule", async () => {
        const ws = await paidWorkspace({
          plan: "ENTERPRISE",
          seats: 12,
          members: 7,
          autoClose: true,
        });
        await decline(await invite(ws, `${ws.tag}-d`));
        await expectSeats(ws.workspaceId, 12, "decline does not shrink early");
        const { scheduleAutoCloseSeats } = await import("./billing-sync");
        await scheduleAutoCloseSeats();
        const scheduled = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.equal(scheduled.pendingSeatQuantity, 7);
        assert.equal(
          scheduled.pendingEffectiveAt?.getTime(),
          scheduled.currentPeriodEnd?.getTime(),
        );
        await applyDueBillingChanges();
        await expectSeats(ws.workspaceId, 12, "not due yet");
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { pendingEffectiveAt: new Date(Date.now() - 1000) },
        });
        await applyDueBillingChanges();
        await expectSeats(ws.workspaceId, 7, "applied at the period end");
      });

      it("does not schedule auto-close when it is off", async () => {
        const ws = await paidWorkspace({ plan: "ENTERPRISE", seats: 12, members: 7 });
        const { scheduleAutoCloseSeats } = await import("./billing-sync");
        await scheduleAutoCloseSeats();
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.equal(billing.pendingSeatQuantity, null);
      });

      it("reserves one seat for one person invited by username and email", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const byName = await invite(ws, `${ws.tag}-person`);
        await expectSeats(ws.workspaceId, 7, "one invite");
        sessionToken = ws.ownerSession;
        const again = await inviteMemberAction(
          null,
          form({ workspaceId: ws.workspaceId, target: byName.person.email!, role: "MEMBER" }),
        );
        assert.equal(again.ok, false);
        // A sibling row that already exists for the same person, by email.
        const byEmail = await prisma.invite.create({
          data: {
            workspaceId: ws.workspaceId,
            token: `${stamp}-${ws.tag}-mail`,
            targetEmail: byName.person.email,
            role: "MEMBER",
            invitedById: byName.invitedById,
            expiresAt: new Date(Date.now() + day),
          },
        });
        await decline(byName);
        await expectSeats(ws.workspaceId, 7, "the email invite still needs it");
        await decline({ ...byName, ...byEmail });
        await expectSeats(ws.workspaceId, 6, "nobody needs it");
      });

      const queuedFor = (workspaceId: string) =>
        prisma.seatSyncOutbox.count({ where: { workspaceId } });
      const pendingRelease = (id: string) =>
        prisma.invite
          .findUniqueOrThrow({ where: { id } })
          .then((row) => row.seatReleasePendingAt !== null);

      /** One cron pass, then another that must not move anything. */
      async function convergeOnce(workspaceId: string, seats: number) {
        const { expirePendingInvites } = await import("./invite-expiry");
        await expirePendingInvites();
        await retryPendingSeatSyncs();
        await expectSeats(workspaceId, seats, "converged");
        assert.equal(await queuedFor(workspaceId), 0, "nothing left queued");
        const changes = stripeState.itemChanges.length;
        await expirePendingInvites();
        await retryPendingSeatSyncs();
        await expectSeats(workspaceId, seats, "second pass");
        assert.equal(stripeState.itemChanges.length, changes, "no second Stripe change");
      }

      async function withMethod<T>(
        target: object,
        name: string,
        replacement: (original: (args: unknown) => Promise<unknown>) => (args: unknown) => unknown,
        run: () => Promise<T>,
      ) {
        const holder = target as Record<string, (args: unknown) => Promise<unknown>>;
        const original = holder[name]!;
        holder[name] = replacement(original.bind(target)) as typeof original;
        try {
          return await run();
        } finally {
          holder[name] = original;
        }
      }

      for (const how of ["decline", "expiry"] as const) {
        it(`retries the second ${how} for one person after its bump was detached`, async () => {
          const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
          const byName = await invite(ws, `${ws.tag}-person`);
          const row = await prisma.invite.create({
            data: {
              workspaceId: ws.workspaceId,
              token: `${stamp}-${ws.tag}-mail`,
              targetEmail: byName.person.email,
              role: "MEMBER",
              invitedById: byName.invitedById,
              expiresAt: new Date(Date.now() + day),
            },
          });
          const byEmail = { ...byName, ...row };
          await decline(byName);
          await expectSeats(ws.workspaceId, 7, "the sibling still needs it");
          assert.equal(await prisma.seatBump.count({ where: { inviteId: byEmail.id } }), 0);
          // Expiry tries twice in one run, so both have to fail.
          const attempts = how === "expiry" ? 2 : 1;
          let failed = 0;
          await withMethod(
            prisma,
            "$transaction",
            (original) => (args) => {
              if (failed < attempts && typeof args === "function" && String(args).includes("seatBump")) {
                failed += 1;
                return Promise.reject(new Error("database went away"));
              }
              return original(args);
            },
            async () => {
              if (how === "decline") await decline(byEmail);
              else await expire(byEmail);
            },
          );
          assert.equal(failed, attempts);
          assert.equal(await pendingRelease(byEmail.id), true);
          await expectSeats(ws.workspaceId, 7, "release failed");
          await convergeOnce(ws.workspaceId, 6);
          assert.equal(await pendingRelease(byEmail.id), false);
        });
      }

      it("converges when the re-read after the shrink fails", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const sent = await invite(ws, `${ws.tag}-inv1`);
        let failed = false;
        await withMethod(
          prisma.workspaceBilling,
          "findUnique",
          (original) => (args) => {
            const select = (args as { select?: object }).select;
            if (!failed && select && Object.keys(select).join() === "stripeSubscriptionId,compAllPlans,discountEndsAt") {
              failed = true;
              return Promise.reject(new Error("database went away"));
            }
            return original(args);
          },
          () => decline(sent),
        );
        assert.equal(failed, true);
        assert.equal(stripeSeats(ws.sub), 7, "Stripe not told yet");
        assert.equal(await queuedFor(ws.workspaceId), 1);
        await convergeOnce(ws.workspaceId, 6);
      });

      it("converges when Stripe fails and the retry cannot be queued again", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const sent = await invite(ws, `${ws.tag}-inv1`);
        let failed = false;
        stripeWritesDown = true;
        try {
          await withMethod(
            prisma.seatSyncOutbox,
            "upsert",
            () => () => {
              failed = true;
              return Promise.reject(new Error("database went away"));
            },
            () => decline(sent),
          );
        } finally {
          stripeWritesDown = false;
        }
        assert.equal(failed, true);
        assert.equal(stripeSeats(ws.sub), 7);
        assert.equal(await queuedFor(ws.workspaceId), 1);
        await convergeOnce(ws.workspaceId, 6);
      });

      async function quoteThenApply(
        ws: { workspaceId: string; ownerSession: string },
        plan: "FREE" | "TEAM" | "BUSINESS",
        seats: number,
      ) {
        const { previewBillingChangeAction, applyWorkspaceBillingAction } = await import(
          "../app/actions/billing"
        );
        const { BILLING_CHARGE_LABEL } = await import("./billing-quote");
        const place = { taxUse: "business", country: "US", region: "CO" };
        const preview = await sessionStore.run(ws.ownerSession, () =>
          previewBillingChangeAction({ workspaceId: ws.workspaceId, plan, seats, ...place }),
        );
        assert.equal(preview.ok, true, preview.ok ? "" : preview.error);
        if (!preview.ok) throw new Error("no preview");
        const changes = stripeState.itemChanges.length;
        const sessions = checkoutSessions.length;
        const applied = await sessionStore.run(ws.ownerSession, () =>
          applyWorkspaceBillingAction(
            null,
            form({ workspaceId: ws.workspaceId, plan, seats: String(seats), ...place }),
          ),
        );
        assert.equal(applied.ok, true, applied.ok ? "" : applied.error);
        return {
          label: BILLING_CHARGE_LABEL[preview.charge],
          due: preview.dueTodayCents,
          prorated: stripeState.itemChanges
            .slice(changes)
            .filter((c) => c.behavior === "create_prorations" && c.monthlyDeltaCents > 0),
          sessions: checkoutSessions.slice(sessions),
        };
      }

      it("labels an added seat on a subscription as prorated, as Stripe is told", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const got = await quoteThenApply(ws, "TEAM", 10);
        assert.equal(got.label, "Prorated, on your next invoice");
        assert.ok(got.due > 0);
        assert.ok(got.prorated.length > 0);
        assert.equal(got.sessions.length, 0, "nothing is collected now");
      });

      it("labels a first checkout as due today, as Stripe opens a payment page", async () => {
        const ws = await paidWorkspace({ plan: "FREE", seats: 5, members: 2 });
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { stripeSubscriptionId: null, currentPeriodEnd: null },
        });
        const got = await quoteThenApply(ws, "TEAM", 7);
        assert.equal(got.label, "Due today");
        assert.equal(got.sessions.length, 1);
        assert.equal(got.prorated.length, 0);
        const cents = got.sessions[0]!.line_items!.reduce(
          (sum, line) => sum + (line.price_data?.unit_amount ?? 0) * line.quantity,
          0,
        );
        assert.equal(cents, got.due);
      });

      it("labels a paid plan moving to Free with extra seats by the checkout it opens", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 8, members: 2 });
        const got = await quoteThenApply(ws, "FREE", 8);
        assert.equal(got.sessions.length, 1, "Stripe opens a payment page");
        assert.equal(got.label, "Due today");
        const cents = got.sessions[0]!.line_items!.reduce(
          (sum, line) => sum + (line.price_data?.unit_amount ?? 0) * line.quantity,
          0,
        );
        assert.equal(got.due, cents);
        assert.equal(got.prorated.length, 0);
      });

      it("says nothing is due when a change adds nothing", async () => {
        const lower = await paidWorkspace({ plan: "TEAM", seats: 10, members: 6 });
        const down = await quoteThenApply(lower, "TEAM", 7);
        const covered = await paidWorkspace({ plan: "TEAM", seats: 10, members: 6 });
        await prisma.workspaceBilling.update({
          where: { workspaceId: covered.workspaceId },
          data: { compAllPlans: true },
        });
        const comp = await quoteThenApply(covered, "BUSINESS", 10);
        const free = await paidWorkspace({ plan: "FREE", seats: 5, members: 2 });
        await prisma.workspaceBilling.update({
          where: { workspaceId: free.workspaceId },
          data: { stripeSubscriptionId: null, currentPeriodEnd: null },
        });
        const included = await quoteThenApply(free, "FREE", 5);
        for (const [name, got] of Object.entries({ down, comp, included })) {
          assert.equal(got.label, "Nothing to pay now", name);
          assert.equal(got.due, 0, name);
          assert.equal(got.prorated.length, 0, name);
          assert.equal(got.sessions.length, 0, name);
        }
      });

      async function withoutSubscription(cover: {
        compAllPlans: boolean;
        discountPercent: number;
        discountEndsAt: Date | null;
      }) {
        const ws = await paidWorkspace({ plan: "FREE", seats: 5, members: 2 });
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { stripeSubscriptionId: null, currentPeriodEnd: null, ...cover },
        });
        return ws;
      }

      const later = () => new Date(Date.now() + 90 * day);

      for (const [name, cover] of [
        ["100% off for good", { compAllPlans: false, discountPercent: 100, discountEndsAt: null }],
        ["100% off for a while", { compAllPlans: false, discountPercent: 100, discountEndsAt: later() }],
      ] as const) {
        it(`says nothing is due with ${name} and no subscription, and still takes a card`, async () => {
          const ws = await withoutSubscription(cover);
          await prisma.workspaceBilling.update({
            where: { workspaceId: ws.workspaceId },
            data: { stripeCouponId: `coupon_${ws.tag}` },
          });
          const got = await quoteThenApply(ws, "TEAM", 7);
          assert.equal(got.label, "Nothing to pay now");
          assert.equal(got.due, 0);
          assert.equal(got.sessions.length, 1, "a card page still opens");
          assert.deepEqual(
            (got.sessions[0] as { discounts?: unknown }).discounts,
            [{ coupon: `coupon_${ws.tag}` }],
          );
        });
      }

      it("says nothing is due on a timed plan code with no subscription, and opens no checkout", async () => {
        const ws = await withoutSubscription({
          compAllPlans: true,
          discountPercent: 100,
          discountEndsAt: later(),
        });
        const got = await quoteThenApply(ws, "TEAM", 7);
        assert.equal(got.label, "Nothing to pay now");
        assert.equal(got.due, 0);
        assert.equal(got.sessions.length, 0);
        assert.equal(got.prorated.length, 0);
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.deepEqual([billing.plan, billing.seatQuantity], ["TEAM", 7]);
      });

      const past = () => new Date(Date.now() - day);

      /** A workspace whose timed plan code has ended before the hourly job ran. */
      async function lapsedCode() {
        const ws = await paidWorkspace({ plan: "FREE", seats: 5, members: 2 });
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: {
            plan: "ENTERPRISE",
            seatQuantity: 100,
            stripeSubscriptionId: null,
            stripeSeatItemId: null,
            stripeBaseItemId: null,
            currentPeriodEnd: new Date(Date.now() + 10 * day),
            compAllPlans: true,
            discountPercent: 100,
            discountEndsAt: past(),
          },
        });
        const { ownerId } = await prisma.workspace.findUniqueOrThrow({
          where: { id: ws.workspaceId },
        });
        const customer = `cus_${ws.tag}`;
        await prisma.user.update({
          where: { id: ownerId },
          data: { stripeCustomerId: customer },
        });
        stripeState.subscriptions.delete(ws.sub);
        return { ...ws, customer };
      }

      /** What Stripe holds once that checkout page is paid. */
      function payCheckout(
        ws: { tag: string; customer: string },
        sent: (typeof checkoutSessions)[number],
      ) {
        const data = (sent as unknown as { subscription_data: { metadata: Record<string, string> } })
          .subscription_data;
        (sent as unknown as { status: string }).status = "complete";
        const id = `${stamp}-${ws.tag}-bought`;
        stripeState.subscriptions.set(id, {
          id,
          customer: ws.customer,
          status: "active",
          metadata: { ...data.metadata },
        });
        sent.line_items!.forEach((line, i) => {
          const price = `${id}-price-${i}`;
          stripeState.prices.set(price, {
            id: price,
            unit_amount: line.price_data!.unit_amount!,
            active: true,
            product: (line.price_data as unknown as { product: string }).product,
            recurring: { interval: "month" },
            metadata: {},
          });
          stripeState.items.set(`${id}-item-${i}`, {
            id: `${id}-item-${i}`,
            subscription: id,
            price,
            quantity: 1,
          });
        });
        return id;
      }

      async function boughtSurvives(workspaceId: string, sub: string) {
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId },
        });
        assert.deepEqual(
          [billing.plan, billing.seatQuantity, billing.stripeSubscriptionId],
          ["TEAM", 7, sub],
        );
        assert.deepEqual(
          [billing.compAllPlans, billing.discountEndsAt],
          [false, null],
        );
        assert.deepEqual(
          [stripeState.subscriptions.get(sub)?.metadata.plan, stripeSeats(sub)],
          ["TEAM", 7],
        );
        assert.equal(stripeState.items.get(billing.stripeSeatItemId!)?.subscription, sub);
      }

      it("sells a plan after a timed code ends, and the hourly job keeps it", async () => {
        const ws = await lapsedCode();
        const got = await quoteThenApply(ws, "TEAM", 7);
        assert.equal(got.label, "Due today");
        assert.equal(got.sessions.length, 1);
        assert.equal(
          got.due,
          got.sessions[0]!.line_items!.reduce(
            (sum, line) => sum + (line.price_data?.unit_amount ?? 0) * line.quantity,
            0,
          ),
        );
        const sub = payCheckout(ws, got.sessions[0]!);
        await handleCheckoutCompleted({ subscription: sub } as never);
        await boughtSurvives(ws.workspaceId, sub);
        await runSeatRenewalStub();
        await boughtSurvives(ws.workspaceId, sub);
      });

      it("does not drop a paid workspace to Free when the webhook is late", async () => {
        const ws = await lapsedCode();
        const got = await quoteThenApply(ws, "TEAM", 7);
        const sub = payCheckout(ws, got.sessions[0]!);
        await runSeatRenewalStub();
        await boughtSurvives(ws.workspaceId, sub);
        await handleCheckoutCompleted({ subscription: sub } as never);
        await boughtSurvives(ws.workspaceId, sub);
      });

      it("drops an ended code to Free only when nothing is paying for it", async () => {
        const ws = await lapsedCode();
        const list = stripeMock.subscriptions.list;
        stripeMock.subscriptions.list = (async () => {
          throw new Error("Stripe is down");
        }) as typeof list;
        try {
          await runSeatRenewalStub();
        } finally {
          stripeMock.subscriptions.list = list;
        }
        const held = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.equal(held.plan, "ENTERPRISE", "unknown is not unpaid");
        await runSeatRenewalStub();
        const free = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.deepEqual(
          [free.plan, free.seatQuantity, free.compAllPlans],
          ["FREE", 5, false],
        );
      });

      it("leaves a code that is still running alone: covered, no checkout", async () => {
        const ws = await lapsedCode();
        const ends = later();
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { discountEndsAt: ends },
        });
        const got = await quoteThenApply(ws, "TEAM", 7);
        assert.equal(got.label, "Nothing to pay now");
        assert.equal(got.sessions.length, 0);
        await runSeatRenewalStub();
        const billing = await prisma.workspaceBilling.findUniqueOrThrow({
          where: { workspaceId: ws.workspaceId },
        });
        assert.deepEqual(
          [billing.plan, billing.seatQuantity, billing.compAllPlans, billing.discountEndsAt?.getTime()],
          ["TEAM", 7, true, ends.getTime()],
        );
      });

      /** A code that ended a minute ago: an open checkout page still holds it. */
      async function justLapsed() {
        const ws = await lapsedCode();
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { discountEndsAt: new Date(Date.now() - 60_000) },
        });
        return ws;
      }

      /** TEAM/7 bought through checkout, then comped to ENTERPRISE/100 until now. */
      async function compOverPaid() {
        const ws = await lapsedCode();
        const got = await quoteThenApply(ws, "TEAM", 7);
        const sub = payCheckout(ws, got.sessions[0]!);
        await handleCheckoutCompleted({ subscription: sub } as never);
        await boughtSurvives(ws.workspaceId, sub);
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: {
            plan: "ENTERPRISE",
            seatQuantity: 100,
            compAllPlans: true,
            discountPercent: 100,
            discountEndsAt: past(),
          },
        });
        return { ...ws, sub };
      }

      const billingOf = (workspaceId: string) =>
        prisma.workspaceBilling.findUniqueOrThrow({ where: { workspaceId } });

      const openBump = (workspaceId: string) =>
        prisma.seatBump.create({ data: { workspaceId, amount: 1 } });

      const stillOpen = async (id: string) =>
        (await prisma.seatBump.findUniqueOrThrow({ where: { id } })).compensatedAt === null;

      it("puts the paid plan and seats back when a code over a subscription ends", async () => {
        const ws = await compOverPaid();
        const bump = await openBump(ws.workspaceId);
        await runSeatRenewalStub();
        const billing = await billingOf(ws.workspaceId);
        assert.deepEqual(
          [billing.plan, billing.seatQuantity, billing.stripeSubscriptionId],
          ["TEAM", 7, ws.sub],
        );
        assert.deepEqual([billing.compAllPlans, billing.discountEndsAt], [false, null]);
        assert.equal(stripeSeats(ws.sub), 7);
        assert.equal(stripeState.subscriptions.get(ws.sub)!.metadata.plan, "TEAM");
        assert.ok(await stillOpen(bump.id));
      });

      for (const how of ["canceled", "missing"] as const) {
        it(`drops to Free when the recorded subscription is ${how}`, async () => {
          const ws = await compOverPaid();
          const retrieve = stripeMock.subscriptions.retrieve;
          if (how === "canceled") {
            stripeState.subscriptions.get(ws.sub)!.status = "canceled";
          } else {
            stripeState.subscriptions.delete(ws.sub);
            stripeMock.subscriptions.retrieve = (async (id: string) => {
              if (id !== ws.sub) return retrieve(id);
              throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
            }) as typeof retrieve;
          }
          try {
            await runSeatRenewalStub();
          } finally {
            stripeMock.subscriptions.retrieve = retrieve;
          }
          const billing = await billingOf(ws.workspaceId);
          assert.deepEqual(
            [billing.plan, billing.seatQuantity, billing.stripeSubscriptionId, billing.compAllPlans],
            ["FREE", 5, null, false],
          );
        });
      }

      it("changes nothing when Stripe cannot say what the recorded subscription is", async () => {
        const ws = await compOverPaid();
        const retrieve = stripeMock.subscriptions.retrieve;
        stripeMock.subscriptions.retrieve = (async (id: string) => {
          if (id !== ws.sub) return retrieve(id);
          throw new Error("Stripe is down");
        }) as typeof retrieve;
        try {
          await runSeatRenewalStub();
        } finally {
          stripeMock.subscriptions.retrieve = retrieve;
        }
        const billing = await billingOf(ws.workspaceId);
        assert.deepEqual([billing.plan, billing.compAllPlans], ["ENTERPRISE", true]);
      });

      it("waits for an open checkout page instead of dropping the plan under it", async () => {
        const ws = await justLapsed();
        const got = await quoteThenApply(ws, "TEAM", 7);
        const bump = await openBump(ws.workspaceId);
        await runSeatRenewalStub();
        assert.equal((await billingOf(ws.workspaceId)).plan, "ENTERPRISE");
        assert.ok(await stillOpen(bump.id));
        const sub = payCheckout(ws, got.sessions[0]!);
        await handleCheckoutCompleted({ subscription: sub } as never);
        // Completing checkout is what marks the seats bought, not the hourly job.
        await boughtSurvives(ws.workspaceId, sub);
      });

      it("never shows Free or voids seat bumps when payment lands mid-run", async () => {
        const ws = await justLapsed();
        const got = await quoteThenApply(ws, "TEAM", 7);
        const bump = await openBump(ws.workspaceId);
        const list = stripeMock.checkout.sessions.list;
        let reached!: () => void;
        let go!: () => void;
        const atStripe = new Promise<void>((resolve) => (reached = resolve));
        const resume = new Promise<void>((resolve) => (go = resolve));
        stripeMock.checkout.sessions.list = (async (opts) => {
          const answer = await list(opts);
          if (opts.customer === ws.customer) {
            reached();
            await resume;
          }
          return answer;
        }) as typeof list;
        try {
          const cron = runSeatRenewalStub();
          await atStripe;
          // Paid right after the hourly job looked; the webhook has to wait.
          const sub = payCheckout(ws, got.sessions[0]!);
          let synced = false;
          // The subscription event, which leaves seat bumps as they are.
          const webhook = syncSubscriptionToWorkspace(
            (await stripeMock.subscriptions.retrieve(sub)) as never,
          ).then(() => (synced = true));
          await new Promise((resolve) => setTimeout(resolve, 300));
          assert.equal(synced, false, "the webhook waits for the hourly job");
          go();
          await Promise.all([cron, webhook]);
          await boughtSurvives(ws.workspaceId, sub);
          assert.ok(await stillOpen(bump.id), "a drop to Free would have voided it");
        } finally {
          stripeMock.checkout.sessions.list = list;
        }
      });

      it("expires a checkout page left open a day past the code, then drops", async () => {
        const ws = await lapsedCode();
        const got = await quoteThenApply(ws, "TEAM", 7);
        await prisma.workspaceBilling.update({
          where: { workspaceId: ws.workspaceId },
          data: { discountEndsAt: new Date(Date.now() - 2 * day) },
        });
        await runSeatRenewalStub();
        assert.equal((got.sessions[0] as unknown as { status: string }).status, "expired");
        assert.equal((await billingOf(ws.workspaceId)).plan, "FREE");
      });

      it("quotes the price again once a timed plan code has ended", async () => {
        const ws = await withoutSubscription({
          compAllPlans: true,
          discountPercent: 100,
          discountEndsAt: new Date(Date.now() - day),
        });
        const got = await quoteThenApply(ws, "TEAM", 7);
        assert.equal(got.label, "Due today");
        assert.ok(got.due > 0);
        assert.equal(got.sessions.length, 1);
      });

      it("keeps the org's bought seats when a child workspace invite ends", async () => {
        const master = await paidWorkspace({ plan: "BUSINESS", seats: 20, members: 2 });
        const { ownerId } = await prisma.workspace.findUniqueOrThrow({
          where: { id: master.workspaceId },
        });
        const child = await prisma.workspace.create({
          data: { name: `${stamp}-${master.tag}-child`, ownerId },
        });
        await prisma.membership.create({
          data: { workspaceId: child.id, userId: ownerId, role: "OWNER" },
        });
        const org = await prisma.organization.create({
          data: { name: `${stamp}-${master.tag}-org`, masterWorkspaceId: master.workspaceId },
        });
        await prisma.workspace.updateMany({
          where: { id: { in: [master.workspaceId, child.id] } },
          data: { organizationId: org.id },
        });
        const inChild = { workspaceId: child.id, ownerSession: master.ownerSession };
        await accept(await invite(inChild, `${master.tag}-a`));
        await decline(await invite(inChild, `${master.tag}-d`));
        await expire(await invite(inChild, `${master.tag}-e`));
        await expectSeats(master.workspaceId, 20, "child invites");
      });

      it("retries a release that failed in the database, and applies it once", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const sent = await invite(ws, `${ws.tag}-inv1`);
        const original = prisma.workspaceBilling.findUnique.bind(prisma.workspaceBilling);
        let failed = false;
        prisma.workspaceBilling.findUnique = (async (args: Parameters<typeof original>[0]) => {
          if (!failed && args.select && Object.keys(args.select).join() === "id") {
            failed = true;
            throw new Error("database went away");
          }
          return original(args);
        }) as unknown as typeof prisma.workspaceBilling.findUnique;
        try {
          await decline(sent);
        } finally {
          prisma.workspaceBilling.findUnique = original;
        }
        assert.equal(failed, true);
        await expectSeats(ws.workspaceId, 7, "release failed");
        const { expirePendingInvites } = await import("./invite-expiry");
        await expirePendingInvites();
        await expectSeats(ws.workspaceId, 6, "retried");
        await expirePendingInvites();
        await expectSeats(ws.workspaceId, 6, "not released twice");
        const row = await prisma.invite.findUniqueOrThrow({ where: { id: sent.id } });
        assert.equal(row.status, "DECLINED");
      });

      it("queues a release that failed at Stripe until DB and Stripe match", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const sent = await invite(ws, `${ws.tag}-inv1`);
        stripeWritesDown = true;
        try {
          await decline(sent);
        } finally {
          stripeWritesDown = false;
        }
        const queued = () =>
          prisma.seatSyncOutbox.count({ where: { workspaceId: ws.workspaceId } });
        assert.equal(await queued(), 1);
        assert.equal(stripeSeats(ws.sub), 7);
        await retryPendingSeatSyncs();
        assert.equal(await queued(), 0);
        await expectSeats(ws.workspaceId, 6, "converged");
        const changes = stripeState.itemChanges.length;
        await retryPendingSeatSyncs();
        assert.equal(stripeState.itemChanges.length, changes);
      });

      async function deleteAccount(who: { id: string; session: string }) {
        const user = await prisma.user.findUniqueOrThrow({ where: { id: who.id } });
        const email = user.email ?? `${user.username}@example.com`;
        await prisma.user.update({ where: { id: who.id }, data: { email } });
        await prisma.emailVerification.create({
          data: {
            userId: who.id,
            email,
            code: "123456",
            expiresAt: new Date(Date.now() + day),
          },
        });
        sessionToken = who.session;
        const { confirmAccountDeletionAction } = await import("../app/actions/account");
        await confirmAccountDeletionAction(null, form({ code: "123456" })).then(
          (result) => assert.fail(result.ok ? "no redirect" : result.error),
          (err: unknown) => {
            const digest = String((err as { digest?: string }).digest ?? "");
            if (!digest.startsWith("NEXT_REDIRECT")) throw err;
          },
        );
        const gone = await prisma.user.findUniqueOrThrow({ where: { id: who.id } });
        assert.ok(gone.deletedAt, "account deleted");
      }

      /** Six seats bought and used: the owner, four members, and an admin who invites. */
      async function wsWithInviter() {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 5 });
        const admin = await makeUser(`${ws.tag}-admin`);
        await prisma.membership.create({
          data: { workspaceId: ws.workspaceId, userId: admin.id, role: "ADMIN" },
        });
        const session = await makeSession(admin.id);
        const sent = await invite({ ...ws, ownerSession: session }, `${ws.tag}-inv`);
        await expectSeats(ws.workspaceId, 7, "invite added one");
        return { ws, sent, inviter: { id: admin.id, session } };
      }

      const failingRelease = <T,>(run: () => Promise<T>) =>
        withMethod(
          prisma,
          "$transaction",
          (original) => (args) =>
            typeof args === "function" && String(args).includes("seatBump") && String(args).includes("settle")
              ? Promise.reject(new Error("database went away"))
              : original(args),
          run,
        );

      for (const who of ["inviter", "invitee"] as const) {
        it(`releases the seat when the ${who} of a pending invite deletes their account`, async () => {
          const { ws, sent, inviter } = await wsWithInviter();
          await deleteAccount(
            who === "inviter" ? inviter : { id: sent.person.id, session: sent.session },
          );
          await expectSeats(ws.workspaceId, 6, "released at deletion");
          const row = await prisma.invite.findUniqueOrThrow({ where: { id: sent.id } });
          assert.equal(row.status, "EXPIRED");
          assert.equal(row.targetUsername, null);
          assert.equal(row.targetEmail, null);
          assert.notEqual(row.token, sent.token);
          await convergeOnce(ws.workspaceId, 6);
        });

        it(`still releases it later when the release fails as the ${who} is deleted`, async () => {
          const { ws, sent, inviter } = await wsWithInviter();
          await failingRelease(() =>
            deleteAccount(
              who === "inviter" ? inviter : { id: sent.person.id, session: sent.session },
            ),
          );
          await expectSeats(ws.workspaceId, 7, "release failed");
          assert.equal(await pendingRelease(sent.id), true);
          await convergeOnce(ws.workspaceId, 6);
          assert.equal(await pendingRelease(sent.id), false);
        });

        it(`keeps a marker that is awaiting retry when the ${who} deletes their account`, async () => {
          const { ws, sent, inviter } = await wsWithInviter();
          await failingRelease(() => decline(sent));
          assert.equal(await pendingRelease(sent.id), true);
          await failingRelease(() =>
            deleteAccount(
              who === "inviter" ? inviter : { id: sent.person.id, session: sent.session },
            ),
          );
          await expectSeats(ws.workspaceId, 7, "still waiting");
          await convergeOnce(ws.workspaceId, 6);
        });
      }

      it("releases a bump whose invite row is already gone", async () => {
        const { ws, sent } = await wsWithInviter();
        await prisma.invite.delete({ where: { id: sent.id } });
        await convergeOnce(ws.workspaceId, 6);
      });

      it("converges when an invite rollback cannot reach Stripe or queue the retry", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const person = await makeUser(`${ws.tag}-inv`);
        sessionToken = ws.ownerSession;
        // Stripe applies the seventh seat, reports a failure, and then stays down.
        failAfter = "meta";
        let queueRefused = 0;
        const result = await withMethod(
          prisma.invite,
          "deleteMany",
          (original) => (args) => {
            stripeWritesDown = true;
            return original(args);
          },
          () =>
            withMethod(
              prisma.seatSyncOutbox,
              "upsert",
              () => () => {
                queueRefused += 1;
                return Promise.reject(new Error("database went away"));
              },
              () =>
                inviteMemberAction(
                  null,
                  form({ workspaceId: ws.workspaceId, target: person.username, role: "MEMBER" }),
                ),
            ),
        ).finally(() => {
          stripeWritesDown = false;
        });
        assert.equal(result.ok, false);
        assert.ok(queueRefused > 0, "the second queue write failed");
        assert.equal(await prisma.invite.count({ where: { workspaceId: ws.workspaceId } }), 0);
        assert.equal(stripeSeats(ws.sub), 7, "Stripe still has the extra seat");
        assert.equal(await queuedFor(ws.workspaceId), 1);
        await convergeOnce(ws.workspaceId, 6);
      });

      it("converges when an accept that adds a seat cannot reach Stripe or queue the retry", async () => {
        const ws = await paidWorkspace({ plan: "TEAM", seats: 6, members: 6 });
        const person = await makeUser(`${ws.tag}-inv`);
        const session = await makeSession(person.id);
        const { ownerId } = await prisma.workspace.findUniqueOrThrow({
          where: { id: ws.workspaceId },
        });
        const row = await prisma.invite.create({
          data: {
            workspaceId: ws.workspaceId,
            token: `${stamp}-${ws.tag}-late`,
            targetUsername: person.username,
            role: "MEMBER",
            invitedById: ownerId,
            expiresAt: new Date(Date.now() + day),
          },
        });
        sessionToken = session;
        stripeWritesDown = true;
        const result = await withMethod(
          prisma.seatSyncOutbox,
          "upsert",
          () => () => Promise.reject(new Error("database went away")),
          () => acceptInviteAction(null, form({ token: row.token })),
        ).finally(() => {
          stripeWritesDown = false;
        });
        assert.equal(result.ok, false);
        assert.equal(stripeSeats(ws.sub), 6);
        assert.equal(await queuedFor(ws.workspaceId), 1);
        await convergeOnce(ws.workspaceId, 7);
      });
    });
  },
);
