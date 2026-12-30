import { compActive, compEnded } from "@/lib/billing-quote";
import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type Stripe from "stripe";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import {
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
import { getStripe } from "@/lib/stripe";
import {
  baseFeeCents,
  parsePlanId,
  PLANS,
  SEAT_FREE_INCLUDED,
  seatPortionCents,
  type BillingInterval,
  type PlanId,
} from "@/lib/plans";
import { paymentFailedEmail } from "@/lib/email-templates";
import { sendEmail } from "@/lib/mail";
import { TAX_CODE, type TaxUse } from "@/lib/tax-place";

const GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** Software as a service (SaaS), business use. Eligible for Stripe Tax. */
export const SAAS_TAX_CODE = TAX_CODE.business;

function productTaxCode(product: Stripe.Product): string | null {
  const code = product.tax_code;
  if (!code) return null;
  return typeof code === "string" ? code : code.id;
}

function intervalFromStripe(
  value: string | null | undefined,
): BillingInterval {
  return value === "year" ? "YEARLY" : "MONTHLY";
}

function stripeInterval(interval: BillingInterval): "month" | "year" {
  return interval === "YEARLY" ? "year" : "month";
}

async function ensureProduct(
  stripe: Stripe,
  name: string,
  metadata: Record<string, string>,
  taxCode: string,
) {
  const existing = await stripe.products.list({ limit: 100 });
  const found = existing.data.find(
    (p) => p.metadata?.rowgonKey === metadata.rowgonKey && p.active,
  );
  if (found) {
    if (productTaxCode(found) !== taxCode) {
      const store = currentSeatOp();
      if (!store) throw new Error("Seat change is missing its billing lock.");
      await fenceCurrentSeatOp(store.billingWorkspaceId);
        await stripe.products.update(
        found.id,
        { tax_code: taxCode },
        { idempotencyKey: seatIdempotency(`product-tax:${found.id}:${taxCode}`) },
      );
    }
    return found.id;
  }
  const createStore = currentSeatOp();
  if (!createStore) throw new Error("Seat change is missing its billing lock.");
  await fenceCurrentSeatOp(createStore.billingWorkspaceId);
  const created = await stripe.products.create(
    {
      name,
      metadata,
      tax_code: taxCode,
    },
    { idempotencyKey: seatIdempotency(`product:${metadata.rowgonKey ?? name}`) },
  );
  return created.id;
}

function productKey(part: string, taxUse: TaxUse): string {
  return taxUse === "personal" ? `${part}_personal` : part;
}

async function planProduct(stripe: Stripe, plan: PlanId, taxUse: TaxUse) {
  const personal = taxUse === "personal";
  return ensureProduct(
    stripe,
    personal ? `Rowgon ${plan} for personal use` : `Rowgon ${plan}`,
    { rowgonKey: productKey(`base_${plan}`, taxUse) },
    TAX_CODE[taxUse],
  );
}

async function seatProduct(stripe: Stripe, taxUse: TaxUse) {
  const personal = taxUse === "personal";
  return ensureProduct(
    stripe,
    personal ? "Rowgon seats for personal use" : "Rowgon seats",
    { rowgonKey: productKey("seats", taxUse) },
    TAX_CODE[taxUse],
  );
}

export async function createCheckoutSubscription(opts: {
  customerId: string;
  workspaceId: string;
  plan: PlanId;
  interval: BillingInterval;
  seats: number;
  successUrl: string;
  cancelUrl: string;
  skipTax?: boolean;
  couponId?: string | null;
  /** Ask for a VAT number. Leave this off for places that do not use VAT. */
  collectVatId?: boolean;
  taxUse?: TaxUse;
}) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured.");

  const { billingWorkspaceId } = await resolveBillingWorkspaceId(opts.workspaceId);
  opts = { ...opts, workspaceId: billingWorkspaceId };
  const seats = Math.max(0, Math.floor(opts.seats));
  const baseCents = baseFeeCents(opts.plan, opts.interval);
  const seatCents =
    opts.interval === "YEARLY"
      ? seatPortionCents(seats) * 10
      : seatPortionCents(seats);
  const recurring = { interval: stripeInterval(opts.interval) as "month" | "year" };

  const taxUse = opts.taxUse ?? "business";
  const seatProductId = await seatProduct(stripe, taxUse);

  const envPriceKey =
    opts.interval === "MONTHLY"
      ? `STRIPE_PRICE_${opts.plan}_MONTHLY`
      : `STRIPE_PRICE_${opts.plan}_YEARLY`;
  const envPrice = opts.plan === "FREE" ? "" : process.env[envPriceKey]?.trim();

  const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
  if (opts.plan !== "FREE") {
    if (envPrice) {
      line_items.push({ price: envPrice, quantity: 1 });
    } else {
      const baseProductId = await planProduct(stripe, opts.plan, taxUse);
      line_items.push({
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: baseCents,
          recurring,
          product: baseProductId,
          tax_behavior: "exclusive",
        },
      });
    }
  }
  if (seatCents > 0) {
    line_items.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: seatCents,
        recurring,
        product: seatProductId,
        tax_behavior: "exclusive",
      },
    });
  }
  if (line_items.length === 0) {
    throw new Error("Free includes 5 people. Add seats before checkout.");
  }

  const customerUpdate: Stripe.Checkout.SessionCreateParams.CustomerUpdate = {
    address: "auto",
  };
  if (opts.collectVatId) customerUpdate.name = "auto";

  await fenceCurrentSeatOp(opts.workspaceId);
  return stripe.checkout.sessions.create({
    mode: "subscription",
    customer: opts.customerId,
    // This account enables Managed Payments by default, which rejects products
    // that have no tax code. Rowgon is not using Stripe as merchant of record.
    managed_payments: { enabled: false },
    // A fully discounted total plus automatic tax leaves the hosted card page
    // unable to load. Tax is turned on for later invoices after checkout.
    automatic_tax: { enabled: !opts.skipTax },
    billing_address_collection: "required",
    customer_update: customerUpdate,
    ...(opts.collectVatId ? { tax_id_collection: { enabled: true } } : {}),
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
    client_reference_id: opts.workspaceId,
    metadata: {
      workspaceId: opts.workspaceId,
      plan: opts.plan,
      seats: String(seats),
      interval: opts.interval,
      taxUse,
    },
    subscription_data: {
      metadata: {
        workspaceId: opts.workspaceId,
        plan: opts.plan,
        seats: String(seats),
        interval: opts.interval,
        taxUse,
      },
    },
    line_items,
    // A 100% code makes the first invoice $0. Still collect a card for when it ends.
    payment_method_collection: "always",
    ...(opts.couponId ? { discounts: [{ coupon: opts.couponId }] } : {}),
  }, {
    idempotencyKey: seatIdempotency(
      `checkout:${opts.workspaceId}:${opts.plan}:${seats}:${opts.interval}:${taxUse}:${opts.skipTax ? "skip" : "tax"}:${opts.couponId ?? "none"}`,
    ),
  });
}

export async function syncSubscriptionToWorkspace(
  subscription: Stripe.Subscription,
) {
  const workspaceId =
    subscription.metadata?.workspaceId?.trim() ||
    (typeof subscription.metadata?.rowgonWorkspaceId === "string"
      ? subscription.metadata.rowgonWorkspaceId
      : "");
  if (!workspaceId) {
    console.warn("[billing] subscription missing workspaceId metadata", subscription.id);
    return;
  }

  await withBillingSeatSerialization(workspaceId, async (billingWorkspaceId) => {
    await fenceCurrentSeatOp(billingWorkspaceId);
    await syncSubscriptionToWorkspaceLocked(subscription, billingWorkspaceId);
  });
}

async function syncSubscriptionToWorkspaceLocked(
  subscription: Stripe.Subscription,
  workspaceId: string,
) {
  const plan =
    parsePlanId(subscription.metadata?.plan) ??
    (subscription.status === "canceled" ? "FREE" : null);
  if (!plan && subscription.status !== "canceled") {
    console.warn("[billing] subscription missing plan metadata", subscription.id);
    return;
  }

  const parsedSeats = Number.parseInt(subscription.metadata?.seats ?? "", 10);
  const seats = Number.isFinite(parsedSeats)
    ? Math.max(0, parsedSeats)
    : SEAT_FREE_INCLUDED;
  const interval = intervalFromStripe(
    subscription.items.data[0]?.price?.recurring?.interval ??
      subscription.metadata?.interval?.toLowerCase(),
  );

  let status: "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE" =
    "ACTIVE";
  if (subscription.status === "past_due") status = "PAST_DUE";
  else if (subscription.status === "canceled") status = "CANCELED";
  else if (subscription.status === "unpaid") status = "UNPAID";
  else if (
    subscription.status === "incomplete" ||
    subscription.status === "incomplete_expired"
  ) {
    status = "INCOMPLETE";
  } else if (subscription.status === "active" || subscription.status === "trialing") {
    status = "ACTIVE";
  }

  const { billingWorkspaceId: previewBillingId } =
    await resolveBillingWorkspaceId(workspaceId);
  const currentBillingPreview = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: previewBillingId },
    select: {
      stripeSeatItemId: true,
      stripeBaseItemId: true,
      taxUse: true,
      plan: true,
    },
  });
  const identified = await identifySubscriptionItems(
    subscription,
    currentBillingPreview,
    (plan as PlanId) ?? "FREE",
    intervalFromStripe(
      subscription.items.data[0]?.price?.recurring?.interval ??
        subscription.metadata?.interval?.toLowerCase(),
    ),
  );
  const keepingFreeSeats =
    (plan ?? "FREE") === "FREE" &&
    status !== "CANCELED" &&
    status !== "UNPAID" &&
    seats > SEAT_FREE_INCLUDED;
  const baseItem = keepingFreeSeats ? null : identified.baseItemId;
  const seatItem = identified.seatItemId;

  const periodStart = subscription.items.data[0]?.current_period_start
    ? new Date(subscription.items.data[0].current_period_start * 1000)
    : subscription.start_date
      ? new Date(subscription.start_date * 1000)
      : null;
  const periodEnd = subscription.items.data[0]?.current_period_end
    ? new Date(subscription.items.data[0].current_period_end * 1000)
    : null;

  const effectivePlan: PlanId =
    status === "CANCELED" || status === "UNPAID" ? "FREE" : (plan as PlanId) ?? "FREE";
  if (
    effectivePlan !== "FREE" &&
    status !== "CANCELED" &&
    status !== "UNPAID" &&
    !baseItem
  ) {
    throw new Error("Paid subscription is missing its base item.");
  }
  const freeCap = PLANS.FREE.maxSeats ?? 10;
  const storedSeatsFromStripe =
    effectivePlan === "FREE"
      ? status === "CANCELED" || status === "UNPAID"
        ? SEAT_FREE_INCLUDED
        : Math.min(freeCap, Math.max(0, seats))
      : seats;

  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  workspaceId = billingWorkspaceId;
  const currentBilling = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: {
      seatQuantity: true,
      compAllPlans: true,
      discountEndsAt: true,
      stripeSeatItemId: true,
      stripeBaseItemId: true,
      taxUse: true,
    },
  });
  const stripeTruthSeats =
    status === "CANCELED" || status === "UNPAID"
      ? SEAT_FREE_INCLUDED
      : await seatsFromStripeSubscription(
          subscription,
          storedSeatsFromStripe,
          interval,
          currentBilling,
          effectivePlan,
        );
  const storedSeats =
    effectivePlan === "FREE"
      ? Math.min(freeCap, Math.max(0, stripeTruthSeats))
      : stripeTruthSeats;
  const existing = currentBilling;
  const timedDiscount = Boolean(
    existing?.discountEndsAt && existing.discountEndsAt.getTime() > Date.now(),
  );
  // Only a code with no end date outranks what Stripe says.
  const ended = compEnded(existing);
  if (existing?.compAllPlans && !existing.discountEndsAt) {
    await prisma.workspaceBilling.update({
      where: { workspaceId },
      data: {
        status: "ACTIVE",
        paymentGraceUntil: null,
        cancelAtPeriodEnd: false,
        ...(subscription.status === "canceled"
          ? {
              stripeSubscriptionId: null,
              stripeBaseItemId: null,
              stripeSeatItemId: null,
            }
          : {}),
      },
    });
    return;
  }

  const fence = currentSeatOp()?.fence;
  if (fence == null) {
    throw new Error("Seat change is missing its billing lock.");
  }
  const existingRow = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: { id: true },
  });
  if (!existingRow) {
    await prisma.workspaceBilling.create({
      data: {
        workspaceId,
        plan: effectivePlan,
        interval: storedSeats > SEAT_FREE_INCLUDED || effectivePlan !== "FREE" ? interval : null,
        status: effectivePlan === "FREE" ? "ACTIVE" : status,
        seatQuantity: storedSeats,
        stripeSubscriptionId: subscription.id,
        stripeBaseItemId: baseItem,
        stripeSeatItemId: seatItem,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
        paymentGraceUntil: status === "PAST_DUE" ? new Date(Date.now() + GRACE_MS) : null,
        seatSyncFence: fence,
      },
    });
    return;
  }
  const synced = await prisma.workspaceBilling.updateMany({
    where: { workspaceId, seatSyncFence: fence },
    data: {
      plan: effectivePlan,
      interval: storedSeats > SEAT_FREE_INCLUDED || effectivePlan !== "FREE" ? interval : null,
      status: effectivePlan === "FREE" ? "ACTIVE" : status,
      seatQuantity: storedSeats,
      stripeSubscriptionId: subscription.id,
      stripeBaseItemId: baseItem,
      stripeSeatItemId: seatItem,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
      ...(timedDiscount ? { compAllPlans: false } : {}),
      ...(ended
        ? {
            compAllPlans: false,
            discountPercent: null,
            discountEndsAt: null,
            stripeCouponId: null,
          }
        : {}),
      ...(status === "ACTIVE"
        ? { paymentGraceUntil: null, lastInvoiceStatus: "paid" }
        : {}),
      ...(status === "PAST_DUE"
        ? { paymentGraceUntil: new Date(Date.now() + GRACE_MS) }
        : {}),
    },
  });
  if (synced.count !== 1) {
    throw new Error("Seat change was overtaken.");
  }
}

type SeatBillingRow = {
  plan: PlanId;
  interval: BillingInterval | null;
  seatQuantity: number;
  stripeSubscriptionId: string | null;
  stripeBaseItemId: string | null;
  stripeSeatItemId: string | null;
  taxUse: string | null;
  stripeCouponId: string | null;
  pendingPlan: PlanId | null;
  pendingSeatQuantity: number | null;
  compAllPlans: boolean;
  discountEndsAt: Date | null;
  seatSyncOperationId: string | null;
  seatSyncFingerprint: string | null;
  seatSyncStartedAt: Date | null;
  seatSyncFence: number;
};

export type SeatIntent = {
  plan?: string | null;
  seats?: number | null;
  taxUse?: string | null;
  coupon?: string | null;
};

const SEAT_SYNC_STALE_MS = 60_000;
const seatOperationStore = new AsyncLocalStorage<{
  billingWorkspaceId: string;
  operationId: string;
  leaseOperationId: string;
  fence: number;
}>();

export function currentSeatOp() {
  return seatOperationStore.getStore();
}

export async function fenceCurrentSeatOp(workspaceId: string) {
  const store = currentSeatOp();
  if (!store) {
    throw new Error("Seat change is missing its billing lock.");
  }
  if (!workspaceId) {
    throw new Error("Seat change is missing its billing workspace.");
  }
  if (workspaceId !== store.billingWorkspaceId) {
    throw new Error("Seat change is missing its billing workspace.");
  }
  await assertSeatFence(store.billingWorkspaceId, store.fence);
  await renewSeatLease(
    store.billingWorkspaceId,
    store.leaseOperationId,
    store.fence,
  );
}

export function seatIdempotency(suffix: string) {
  const op = currentSeatOp()?.operationId;
  if (!op) {
    throw new Error("Seat change is missing its billing lock.");
  }
  return `seats:${op}:${suffix}`;
}

async function withBillingSeatLock<T>(
  billingWorkspaceId: string,
  fn: (tx: {
    $executeRaw: typeof prisma.$executeRaw;
    workspaceBilling: typeof prisma.workspaceBilling;
    seatBump: typeof prisma.seatBump;
    seatSyncOutbox: typeof prisma.seatSyncOutbox;
  }) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${billingWorkspaceId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
    return fn(tx);
  }, { timeout: 30_000, maxWait: 10_000 });
}

function seatItemId(billing: {
  plan: string;
  stripeSeatItemId: string | null;
  stripeBaseItemId: string | null;
}) {
  return billing.plan === "FREE"
    ? billing.stripeSeatItemId ?? billing.stripeBaseItemId
    : billing.stripeSeatItemId;
}

function seatFingerprint(
  billing: SeatBillingRow,
  seats: number,
  intent?: SeatIntent,
) {
  const storedTaxUse = billing.taxUse === "personal" ? "personal" : "business";
  const taxUse =
    intent?.taxUse === "personal" || intent?.taxUse === "business"
      ? intent.taxUse
      : storedTaxUse;
  return [
    intent?.plan ?? billing.plan,
    billing.interval ?? "none",
    taxUse,
    billing.stripeSubscriptionId ?? "none",
    String(intent?.seats ?? seats),
    seatItemId(billing) ?? "none",
    intent?.coupon ?? billing.stripeCouponId ?? "none",
    billing.pendingPlan ?? "none",
    String(billing.pendingSeatQuantity ?? "none"),
  ].join("|");
}

async function claimSeatOperation(
  billingWorkspaceId: string,
  seats: number,
  intent?: SeatIntent,
) {
  const held = seatOperationStore.getStore();
  if (held?.billingWorkspaceId === billingWorkspaceId) {
    const billing = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: billingWorkspaceId },
    });
    if (!billing) throw new Error("Workspace billing is missing.");
    return {
      operationId: `${held.operationId}:${seatFingerprint(billing, seats, intent)}`,
      leaseOperationId: held.leaseOperationId,
      billing,
      fingerprint: seatFingerprint(billing, seats, intent),
      fence: held.fence,
      nested: true,
    };
  }
  const started = Date.now();
  while (Date.now() - started < SEAT_SYNC_STALE_MS + 15_000) {
    const claimed = await withBillingSeatLock(billingWorkspaceId, async (tx) => {
      const billing = await tx.workspaceBilling.findUnique({
        where: { workspaceId: billingWorkspaceId },
      });
      if (!billing) throw new Error("Workspace billing is missing.");
      const fingerprint = seatFingerprint(billing, seats, intent);
      const inFlight =
        billing.seatSyncStartedAt &&
        Date.now() - billing.seatSyncStartedAt.getTime() < SEAT_SYNC_STALE_MS;
      if (inFlight) return null;
      const reuse =
        billing.seatSyncOperationId &&
        billing.seatSyncFingerprint === fingerprint;
      const operationId = reuse
        ? billing.seatSyncOperationId!
        : crypto.randomUUID();
      const fence = billing.seatSyncFence + 1;
      await tx.workspaceBilling.update({
        where: { workspaceId: billingWorkspaceId },
        data: {
          seatSyncOperationId: operationId,
          seatSyncFingerprint: fingerprint,
          seatSyncStartedAt: new Date(),
          seatSyncFence: fence,
        },
      });
      return {
        operationId,
        leaseOperationId: operationId,
        billing,
        fingerprint,
        fence,
        nested: false,
      };
    });
    if (claimed) return claimed;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Seat change is already in progress.");
}

async function finishSeatOperation(
  billingWorkspaceId: string,
  operationId: string,
  fence: number,
  ok: boolean,
) {
  await withBillingSeatLock(billingWorkspaceId, async (tx) => {
    const billing = await tx.workspaceBilling.findUnique({
      where: { workspaceId: billingWorkspaceId },
      select: { seatSyncOperationId: true, seatSyncFence: true },
    });
    if (
      billing?.seatSyncOperationId !== operationId ||
      billing.seatSyncFence !== fence
    ) {
      return;
    }
    await tx.workspaceBilling.update({
      where: { workspaceId: billingWorkspaceId },
      data: ok
        ? {
            seatSyncOperationId: null,
            seatSyncFingerprint: null,
            seatSyncStartedAt: null,
          }
        : { seatSyncStartedAt: null },
    });
  });
}

async function assertSeatFence(billingWorkspaceId: string, fence: number) {
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: { seatSyncFence: true },
  });
  if (!billing || billing.seatSyncFence !== fence) {
    throw new Error("Seat change was overtaken.");
  }
}

async function renewSeatLease(
  billingWorkspaceId: string,
  operationId: string,
  fence: number,
) {
  const updated = await prisma.workspaceBilling.updateMany({
    where: {
      workspaceId: billingWorkspaceId,
      seatSyncOperationId: operationId,
      seatSyncFence: fence,
    },
    data: { seatSyncStartedAt: new Date() },
  });
  if (updated.count !== 1) {
    throw new Error("Seat change was overtaken.");
  }
}

async function writeBillingIfFence(
  billingWorkspaceId: string,
  fence: number,
  data: {
    seatQuantity?: number;
    stripeSeatItemId?: string | null;
    stripeBaseItemId?: string | null;
    pendingSeatQuantity?: number | null;
    pendingEffectiveAt?: Date | null;
    pendingPlan?: PlanId | null;
    plan?: PlanId;
    taxUse?: string;
    autoCloseEmptySeats?: boolean;
    stripeSubscriptionId?: string | null;
    interval?: BillingInterval | null;
  },
) {
  const updated = await prisma.workspaceBilling.updateMany({
    where: { workspaceId: billingWorkspaceId, seatSyncFence: fence },
    data,
  });
  if (updated.count !== 1) {
    throw new Error("Seat change was overtaken.");
  }
}

function stripeItemConfirmedMissing(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const status =
    error && typeof error === "object" && "statusCode" in error
      ? Number((error as { statusCode?: unknown }).statusCode)
      : 0;
  return (
    status === 404 ||
    code === "resource_missing" ||
    /missing seat item|No such subscription_item|resource_missing/i.test(message)
  );
}

function seatsFromMonthlyCents(cents: number) {
  for (let seats = SEAT_FREE_INCLUDED; seats <= 500; seats += 1) {
    if (seatPortionCents(seats) === cents) return seats;
  }
  return null;
}

function planBaseAmounts(interval: BillingInterval) {
  return (["TEAM", "BUSINESS", "ENTERPRISE"] as PlanId[]).map((plan) =>
    baseFeeCents(plan, interval),
  );
}

async function itemPriceDetails(item: Stripe.SubscriptionItem) {
  const stripe = getStripe();
  const priceId = typeof item.price === "string" ? item.price : item.price?.id;
  let unitAmount =
    typeof item.price === "object" && item.price ? item.price.unit_amount : null;
  let productId =
    typeof item.price === "object" && item.price
      ? typeof item.price.product === "string"
        ? item.price.product
        : item.price.product?.id ?? null
      : null;
  if ((unitAmount == null || !productId) && priceId && stripe) {
    const price = await stripe.prices.retrieve(priceId);
    unitAmount = unitAmount ?? price.unit_amount;
    productId =
      productId ??
      (typeof price.product === "string" ? price.product : price.product?.id ?? null);
  }
  return { priceId, unitAmount, productId };
}

async function identifySubscriptionItems(
  subscription: Stripe.Subscription,
  billing: {
    stripeSeatItemId: string | null;
    stripeBaseItemId: string | null;
    taxUse: string | null;
  } | null,
  plan: PlanId,
  interval: BillingInterval,
) {
  const items = subscription.items?.data ?? [];
  const stripe = getStripe();
  const taxUse = billing?.taxUse === "personal" ? "personal" : "business";
  let seatProductId: string | null = null;
  if (stripe) {
    try {
      seatProductId = await seatProduct(stripe, taxUse);
    } catch {
      seatProductId = null;
    }
  }
  const baseAmounts = new Set(planBaseAmounts(interval));
  let seatItem: Stripe.SubscriptionItem | null = null;
  if (billing?.stripeSeatItemId) {
    seatItem = items.find((item) => item.id === billing.stripeSeatItemId) ?? null;
  }
  if (!seatItem) {
    for (const item of items) {
      const details = await itemPriceDetails(item);
      if (seatProductId && details.productId === seatProductId) {
        seatItem = item;
        break;
      }
    }
  }
  if (!seatItem) {
    for (const item of items) {
      if (billing?.stripeBaseItemId && item.id === billing.stripeBaseItemId) {
        continue;
      }
      const details = await itemPriceDetails(item);
      if (details.unitAmount == null || details.unitAmount <= 0) continue;
      if (baseAmounts.has(details.unitAmount)) continue;
      const monthly =
        interval === "YEARLY"
          ? Math.round(details.unitAmount / 10)
          : details.unitAmount;
      if (seatsFromMonthlyCents(monthly) != null) {
        seatItem = item;
        break;
      }
    }
  }
  let baseItem: Stripe.SubscriptionItem | null = null;
  if (billing?.stripeBaseItemId) {
    baseItem = items.find((item) => item.id === billing.stripeBaseItemId) ?? null;
  }
  if (!baseItem && plan !== "FREE") {
    for (const item of items) {
      if (seatItem && item.id === seatItem.id) continue;
      const details = await itemPriceDetails(item);
      if (details.unitAmount != null && baseAmounts.has(details.unitAmount)) {
        baseItem = item;
        break;
      }
    }
  }
  return {
    seatItemId: seatItem?.id ?? null,
    baseItemId: plan === "FREE" ? null : (baseItem?.id ?? null),
    seatItem,
  };
}

async function seatsFromStripeSubscription(
  subscription: Stripe.Subscription,
  metadataSeats: number,
  interval: BillingInterval,
  billing: {
    stripeSeatItemId: string | null;
    stripeBaseItemId: string | null;
    taxUse: string | null;
  } | null,
  plan: PlanId,
) {
  const identified = await identifySubscriptionItems(
    subscription,
    billing,
    plan,
    interval,
  );
  const seatItem = identified.seatItem;
  if (!seatItem) {
    return Math.max(0, metadataSeats);
  }
  if (seatItem.quantity != null && seatItem.quantity !== 1) {
    throw new Error("Stripe seat item quantity does not match the saved seat count.");
  }
  const details = await itemPriceDetails(seatItem);
  if (details.unitAmount == null) return metadataSeats;
  const monthly =
    interval === "YEARLY" ? Math.round(details.unitAmount / 10) : details.unitAmount;
  return seatsFromMonthlyCents(monthly) ?? metadataSeats;
}

async function reusableSeatPrice(
  stripe: Stripe,
  itemId: string | null,
  cents: number,
  interval: BillingInterval,
  productId: string,
) {
  if (!itemId) return null;
  const item = await stripe.subscriptionItems.retrieve(itemId);
  const priceId = typeof item.price === "string" ? item.price : item.price?.id;
  if (!priceId) return null;
  const price = await stripe.prices.retrieve(priceId);
  const product =
    typeof price.product === "string" ? price.product : price.product?.id;
  if (
    price.active &&
    price.unit_amount === Math.max(cents, 0) &&
    price.recurring?.interval === stripeInterval(interval) &&
    product === productId
  ) {
    return price.id;
  }
  return price.id;
}

async function syncStripeSeatsFromBilling(opts: {
  billingWorkspaceId: string;
  billing: SeatBillingRow;
  seats: number;
  writeSeatQuantity: boolean;
  operationId: string;
  leaseOperationId: string;
  fence: number;
}) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured.");
  if (!opts.billing.stripeSubscriptionId) {
    throw new Error("Workspace has no paid subscription.");
  }
  if (!opts.billing.interval) throw new Error("Missing billing interval.");

  const seats = Math.max(0, opts.seats);
  const seatCents =
    opts.billing.interval === "YEARLY"
      ? seatPortionCents(seats) * 10
      : seatPortionCents(seats);
  const taxUse = opts.billing.taxUse === "personal" ? "personal" : "business";
  const seatProductId = await seatProduct(stripe, taxUse);
  const idempotencyKey = `seats:${opts.operationId}`;

  await assertSeatFence(opts.billingWorkspaceId, opts.fence);
  await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
  const latest = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: opts.billingWorkspaceId },
  });
  if (!latest) throw new Error("Workspace billing is missing.");
  let existingSeatItemId = seatItemId(latest);
  if (existingSeatItemId) {
    try {
      const live = await stripe.subscriptionItems.retrieve(existingSeatItemId);
      if (!live?.id) existingSeatItemId = null;
    } catch (error) {
      if (!stripeItemConfirmedMissing(error)) throw error;
      existingSeatItemId = null;
    }
  }
  let liveBaseItemId = latest.stripeBaseItemId;
  if (latest.plan !== "FREE") {
    liveBaseItemId = await adoptLiveBaseItem({
      stripe,
      subscriptionId: opts.billing.stripeSubscriptionId,
      storedId: latest.stripeBaseItemId,
      billingWorkspaceId: opts.billingWorkspaceId,
      fence: opts.fence,
      interval: opts.billing.interval ?? "MONTHLY",
      plan: latest.plan as PlanId,
    });
    if (latest.stripeBaseItemId && !liveBaseItemId) {
      throw new Error("Paid subscription is missing its base item.");
    }
  }
  existingSeatItemId = await adoptLiveSeatItem({
    stripe,
    subscriptionId: opts.billing.stripeSubscriptionId,
    seatProductId,
    storedId: existingSeatItemId,
    billingWorkspaceId: opts.billingWorkspaceId,
    fence: opts.fence,
    baseItemId: liveBaseItemId,
  });
  if (
    latest.plan === "FREE" &&
    latest.stripeBaseItemId &&
    latest.stripeBaseItemId !== existingSeatItemId &&
    latest.stripeBaseItemId !== latest.stripeSeatItemId
  ) {
    const baseIsSeat = await liveItemIsSeat(
      stripe,
      latest.stripeBaseItemId,
      seatProductId,
    );
    if (baseIsSeat) {
      await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
        stripeSeatItemId: latest.stripeBaseItemId,
        stripeBaseItemId: null,
      });
      existingSeatItemId = latest.stripeBaseItemId;
    } else {
      await fenceCurrentSeatOp(opts.billingWorkspaceId);
      try {
        await stripe.subscriptionItems.del(
          latest.stripeBaseItemId,
          { proration_behavior: "none" },
          { idempotencyKey: `${idempotencyKey}:free-base-del` },
        );
      } catch (error) {
        if (!stripeItemConfirmedMissing(error)) throw error;
      }
      await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
        stripeBaseItemId: null,
      });
    }
  } else if (
    latest.plan === "FREE" &&
    latest.stripeBaseItemId &&
    !latest.stripeSeatItemId
  ) {
    const baseIsSeat = await liveItemIsSeat(
      stripe,
      latest.stripeBaseItemId,
      seatProductId,
    );
    if (!baseIsSeat) {
      throw new Error("FREE base item is not a seat item.");
    }
    await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
      stripeSeatItemId: latest.stripeBaseItemId,
      stripeBaseItemId: null,
    });
    existingSeatItemId = latest.stripeBaseItemId;
  }

  let priceId: string | null = null;
  let previousPriceId: string | null = null;
  if (seatCents > 0) {
    const reused = await reusableSeatPrice(
      stripe,
      existingSeatItemId,
      seatCents,
      opts.billing.interval,
      seatProductId,
    );
    if (reused) {
      const current = await stripe.prices.retrieve(reused);
      const product =
        typeof current.product === "string"
          ? current.product
          : current.product?.id;
      if (
        current.active &&
        current.unit_amount === Math.max(seatCents, 0) &&
        current.recurring?.interval === stripeInterval(opts.billing.interval) &&
        product === seatProductId
      ) {
        priceId = reused;
      } else {
        previousPriceId = reused;
      }
    }
    if (!priceId) {
      const price = await stripe.prices.create(
        {
          currency: "usd",
          unit_amount: Math.max(seatCents, 0),
          recurring: {
            interval: opts.billing.interval === "YEARLY" ? "year" : "month",
          },
          product: seatProductId,
          tax_behavior: "exclusive",
          metadata: {
            workspaceId: opts.billingWorkspaceId,
            seats: String(seats),
          },
        },
        { idempotencyKey: `${idempotencyKey}:price` },
      );
      priceId = price.id;
    }
  }

  if (existingSeatItemId) {
    if (seatCents <= 0) {
      await assertSeatFence(opts.billingWorkspaceId, opts.fence);
      await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
      await stripe.subscriptionItems.del(
        existingSeatItemId,
        { proration_behavior: "create_prorations" },
        { idempotencyKey: `${idempotencyKey}:del` },
      );
      await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
        ...(opts.writeSeatQuantity ? { seatQuantity: seats } : {}),
        stripeSeatItemId: null,
        ...(latest.plan === "FREE" ? { stripeBaseItemId: null } : {}),
      });
    } else if (priceId) {
      await assertSeatFence(opts.billingWorkspaceId, opts.fence);
      await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
      await stripe.subscriptionItems.update(
        existingSeatItemId,
        {
          price: priceId,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: `${idempotencyKey}:update` },
      );
      if (opts.writeSeatQuantity) {
        await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
          seatQuantity: seats,
          pendingSeatQuantity: null,
          pendingEffectiveAt: latest.pendingPlan ? latest.pendingEffectiveAt : null,
        });
      }
    }
  } else if (seatCents > 0 && priceId) {
    const still = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: opts.billingWorkspaceId },
    });
    if (!still) throw new Error("Workspace billing is missing.");
    const again = seatItemId(still);
    if (again) {
      await assertSeatFence(opts.billingWorkspaceId, opts.fence);
      await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
      await stripe.subscriptionItems.update(
        again,
        {
          price: priceId,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: `${idempotencyKey}:update` },
      );
    } else {
      await assertSeatFence(opts.billingWorkspaceId, opts.fence);
      await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
      const item = await stripe.subscriptionItems.create(
        {
          subscription: opts.billing.stripeSubscriptionId,
          price: priceId,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: `${idempotencyKey}:create` },
      );
      await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
        ...(opts.writeSeatQuantity
          ? {
              seatQuantity: seats,
              pendingSeatQuantity: null,
              pendingEffectiveAt: still.pendingPlan ? still.pendingEffectiveAt : null,
            }
          : {}),
        stripeSeatItemId: item.id,
      });
    }
  } else if (opts.writeSeatQuantity) {
    await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
      seatQuantity: seats,
      pendingSeatQuantity: null,
      pendingEffectiveAt: latest.pendingPlan ? latest.pendingEffectiveAt : null,
    });
  }

  await assertSeatFence(opts.billingWorkspaceId, opts.fence);
  await renewSeatLease(opts.billingWorkspaceId, opts.leaseOperationId, opts.fence);
  await stripe.subscriptions.update(
    opts.billing.stripeSubscriptionId,
    {
      metadata: {
        workspaceId: opts.billingWorkspaceId,
        plan: opts.billing.plan,
        seats: String(seats),
        interval: opts.billing.interval,
        taxUse,
      },
    },
    { idempotencyKey: `${idempotencyKey}:meta` },
  );

  if (previousPriceId && priceId && previousPriceId !== priceId) {
    const subscriptions = await prisma.workspaceBilling.findMany({
      where: { stripeSubscriptionId: { not: null } },
      select: { stripeSubscriptionId: true },
    });
    const seen = new Set<string>();
    let stillUsed = false;
    for (const row of subscriptions) {
      const subscriptionId = row.stripeSubscriptionId;
      if (!subscriptionId || seen.has(subscriptionId)) continue;
      seen.add(subscriptionId);
      const listed = await stripe.subscriptionItems.list({
        subscription: subscriptionId,
        limit: 100,
      });
      if (
        listed.data.some((item) => {
          const itemPrice =
            typeof item.price === "string" ? item.price : item.price?.id;
          return itemPrice === previousPriceId;
        })
      ) {
        stillUsed = true;
        break;
      }
    }
    if (!stillUsed) {
      await fenceCurrentSeatOp(opts.billingWorkspaceId);
      await stripe.prices.update(
        previousPriceId,
        { active: false },
        { idempotencyKey: `${idempotencyKey}:archive:${previousPriceId}` },
      );
    }
  }

  const stored = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: opts.billingWorkspaceId },
  });
  const storedItem = stored ? seatItemId(stored) : null;
  if (seatCents > 0) {
    if (!storedItem) {
      throw new Error("Stripe seat item is missing after sync.");
    }
    const live = await stripe.subscriptionItems.retrieve(storedItem);
    if (!live?.id) {
      throw new Error("Stripe seat item is missing after sync.");
    }
    const livePriceId =
      typeof live.price === "string" ? live.price : live.price?.id;
    if (!livePriceId) {
      throw new Error("Stripe seat item has no price after sync.");
    }
    const livePrice = await stripe.prices.retrieve(livePriceId);
    if (livePrice.unit_amount !== Math.max(seatCents, 0)) {
      throw new Error("Stripe seat item price does not match the saved seat count.");
    }
    if (live.quantity != null && live.quantity !== 1) {
      throw new Error("Stripe seat item quantity does not match the saved seat count.");
    }
  }
  const sub = await stripe.subscriptions.retrieve(opts.billing.stripeSubscriptionId);
  if (String(sub.metadata?.seats ?? "") !== String(seats)) {
    throw new Error("Stripe seats do not match the saved seat count.");
  }
}

async function runSeatSync(
  workspaceId: string,
  seatsFor: (billing: SeatBillingRow) => number,
  writeSeatQuantity: boolean,
) {
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  const preview = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
  });
  if (!preview) throw new Error("Workspace billing is missing.");
  if (!preview.stripeSubscriptionId && preview.plan === "FREE") {
    return;
  }
  const seats = Math.max(0, seatsFor(preview));
  if (compActive(preview)) {
    if (writeSeatQuantity) {
      await withBillingSeatLock(billingWorkspaceId, async (tx) => {
        const fresh = await tx.workspaceBilling.findUnique({
          where: { workspaceId: billingWorkspaceId },
        });
        if (!fresh) throw new Error("Workspace billing is missing.");
        const lockedSeats = Math.max(0, seatsFor(fresh));
        const max = PLANS[fresh.plan as PlanId].maxSeats;
        if (max != null && lockedSeats > max) {
          throw new Error(`${PLANS[fresh.plan as PlanId].name} allows up to ${max} seats.`);
        }
        await tx.workspaceBilling.update({
          where: { workspaceId: billingWorkspaceId },
          data: { seatQuantity: lockedSeats },
        });
      });
    }
    return;
  }
  const claimed = await claimSeatOperation(billingWorkspaceId, seats);
  const run = async () => {
    const billing = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: billingWorkspaceId },
    });
    if (!billing) throw new Error("Workspace billing is missing.");
    const lockedSeats = Math.max(
      0,
      writeSeatQuantity ? seatsFor(billing) : billing.seatQuantity,
    );
    await syncStripeSeatsFromBilling({
      billingWorkspaceId,
      billing,
      seats: lockedSeats,
      writeSeatQuantity,
      operationId: claimed.operationId,
      leaseOperationId: claimed.leaseOperationId,
      fence: claimed.fence,
    });
  };
  if (claimed.nested) {
    await run();
    return;
  }
  try {
    await seatOperationStore.run(
      {
        billingWorkspaceId,
        operationId: claimed.operationId,
        leaseOperationId: claimed.leaseOperationId,
        fence: claimed.fence,
      },
      run,
    );
    await finishSeatOperation(
      billingWorkspaceId,
      claimed.operationId,
      claimed.fence,
      true,
    );
  } catch (error) {
    await finishSeatOperation(
      billingWorkspaceId,
      claimed.operationId,
      claimed.fence,
      false,
    );
    if (error instanceof Error && /overtaken/i.test(error.message)) {
      await enqueueSeatSyncRetry(billingWorkspaceId, error);
    }
    throw error;
  }
}

/** Increase billed seats on an existing paid subscription (prorates). */
export async function bumpSubscriptionSeats(
  workspaceId: string,
  newSeats: number,
) {
  await runSeatSync(
    workspaceId,
    (billing) => Math.max(newSeats, billing.seatQuantity),
    true,
  );
}

/** Set Stripe seats to the current DB quantity. Errors surface; never fake success. */
export async function reconcileSubscriptionSeatsToDb(workspaceId: string) {
  await runSeatSync(workspaceId, (billing) => billing.seatQuantity, false);
}

/** Record a committed seat bump so compensation can undo only that bump once. */
export async function recordSeatBump(opts: {
  workspaceId: string;
  amount: number;
  inviteId?: string | null;
}) {
  if (opts.amount <= 0) return null;
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(opts.workspaceId);
  const bump = await prisma.seatBump.create({
    data: {
      workspaceId: billingWorkspaceId,
      inviteId: opts.inviteId ?? null,
      amount: opts.amount,
    },
  });
  return bump.id;
}

/** Compensation helper: drop only this bump, once, then reconcile Stripe to DB. */
export async function compensateSeatBump(bumpId: string) {
  const bump = await prisma.seatBump.findUnique({ where: { id: bumpId } });
  if (!bump) return;
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(bump.workspaceId);
  // The queued Stripe sync written with the shrink, if this call shrank.
  let queued: { id: string; updatedAt: Date } | null = null;
  if (!bump.compensatedAt) {
    await withBillingSeatLock(billingWorkspaceId, async (tx) => {
      const current = await tx.seatBump.findUnique({ where: { id: bumpId } });
      if (!current || current.compensatedAt) return;
      const billing = await tx.workspaceBilling.findUnique({
        where: { workspaceId: billingWorkspaceId },
        select: {
          seatQuantity: true,
          stripeSubscriptionId: true,
          compAllPlans: true,
          discountEndsAt: true,
        },
      });
      if (!billing) throw new Error("Workspace billing is missing.");
      const restored = Math.max(0, billing.seatQuantity - current.amount);
      await tx.workspaceBilling.update({
        where: { workspaceId: billingWorkspaceId },
        data: { seatQuantity: restored },
      });
      await tx.seatBump.update({
        where: { id: bumpId },
        data: { compensatedAt: new Date() },
      });
      if (billing.stripeSubscriptionId && !compActive(billing)) {
        // Written with the shrink: Stripe catches up even if nothing below runs.
        queued = await tx.seatSyncOutbox.upsert({
          where: { workspaceId: billingWorkspaceId },
          create: { workspaceId: billingWorkspaceId },
          update: { attempts: 0, lastError: null },
        });
      }
    });
  }
  try {
    await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
  } catch (error) {
    await enqueueSeatSyncRetry(billingWorkspaceId, error);
    throw error;
  }
  const sent = queued as { id: string; updatedAt: Date } | null;
  if (sent) {
    await prisma.seatSyncOutbox.deleteMany({
      where: { id: sent.id, updatedAt: sent.updatedAt },
    });
  }
}

/**
 * Purchased capacity is what is left of seatQuantity after the increments that
 * open invites added (uncompensated SeatBump rows). This records how much of the
 * current quantity is still such an increment. Zero means all of it is bought.
 */
export async function setSeatsAbovePurchased(
  billingWorkspaceId: string,
  amount: number,
  client: Pick<Prisma.TransactionClient, "seatBump"> = prisma,
) {
  const bumps = await client.seatBump.findMany({
    where: { workspaceId: billingWorkspaceId, compensatedAt: null },
    orderBy: { createdAt: "asc" },
  });
  let left = Math.max(0, amount);
  for (const bump of bumps) {
    const keep = Math.min(left, bump.amount);
    left -= keep;
    if (keep === bump.amount) continue;
    await client.seatBump.update({
      where: { id: bump.id },
      data: keep > 0 ? { amount: keep } : { compensatedAt: new Date() },
    });
  }
  if (left > 0) {
    await client.seatBump.create({
      data: { workspaceId: billingWorkspaceId, amount: left },
    });
  }
}

export async function compensateInviteBump(
  inviteId: string,
  opts?: { required?: boolean },
) {
  const bump = await prisma.seatBump.findFirst({
    where: { inviteId, compensatedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!bump) {
    // A bump already settled into purchased capacity needs no undo.
    if (opts?.required && !(await prisma.seatBump.findFirst({ where: { inviteId } }))) {
      throw new Error("Invite seat bump is missing.");
    }
    return;
  }
  await compensateSeatBump(bump.id);
}

/** Compensation helper: drop only this invite's bump, then reconcile Stripe to DB. */
export async function decrementSeatBumpAndReconcile(
  _workspaceId: string,
  _bumpedBy: number,
  bumpId?: string,
) {
  if (!bumpId) return;
  await compensateSeatBump(bumpId);
}

export async function enqueueSeatSyncRetry(workspaceId: string, error: unknown) {
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  const message = error instanceof Error ? error.message : String(error);
  await prisma.seatSyncOutbox.upsert({
    where: { workspaceId: billingWorkspaceId },
    create: { workspaceId: billingWorkspaceId, attempts: 1, lastError: message },
    update: { attempts: { increment: 1 }, lastError: message },
  });
}

export async function retryPendingSeatSyncs() {
  // Least recently tried first, so failing rows cannot starve the rest.
  const rows = await prisma.seatSyncOutbox.findMany({
    orderBy: { updatedAt: "asc" },
    take: 50,
  });
  let processed = 0;
  for (const row of rows) {
    try {
      await reconcileSubscriptionSeatsToDb(row.workspaceId);
      await prisma.seatSyncOutbox.deleteMany({
        where: { id: row.id, updatedAt: row.updatedAt },
      });
      processed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await prisma.seatSyncOutbox.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 }, lastError: message },
      });
    }
  }
  return processed;
}

export async function withBillingSeatSerialization<T>(
  workspaceId: string,
  fn: (billingWorkspaceId: string) => Promise<T>,
  intent?: SeatIntent,
): Promise<T> {
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  const preview = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: { seatQuantity: true },
  });
  const claimed = await claimSeatOperation(
    billingWorkspaceId,
    intent?.seats ?? preview?.seatQuantity ?? 5,
    intent,
  );
  if (claimed.nested) {
    return fn(billingWorkspaceId);
  }
  try {
    const result = await seatOperationStore.run(
      {
        billingWorkspaceId,
        operationId: claimed.operationId,
        leaseOperationId: claimed.leaseOperationId,
        fence: claimed.fence,
      },
      () => fn(billingWorkspaceId),
    );
    await finishSeatOperation(
      billingWorkspaceId,
      claimed.operationId,
      claimed.fence,
      true,
    );
    return result;
  } catch (error) {
    await finishSeatOperation(
      billingWorkspaceId,
      claimed.operationId,
      claimed.fence,
      false,
    );
    throw error;
  }
}

export async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
  const stripe = getStripe();
  if (!stripe) return;
  const subId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id;
  if (!subId) return;
  let subscription = await stripe.subscriptions.retrieve(subId);
  const workspaceId =
    subscription.metadata?.workspaceId?.trim() ||
    session.metadata?.workspaceId?.trim() ||
    "";
  if (!workspaceId) {
    console.warn("[billing] checkout missing workspaceId metadata", subId);
    return;
  }
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  await withBillingSeatSerialization(billingWorkspaceId, async () => {
    await fenceCurrentSeatOp(billingWorkspaceId);
    if (!subscription.metadata?.workspaceId && session.metadata?.workspaceId) {
      await fenceCurrentSeatOp(billingWorkspaceId);
      subscription = await stripe.subscriptions.update(
        subId,
        {
          metadata: {
            workspaceId: session.metadata.workspaceId,
            plan: session.metadata.plan ?? "",
            seats:
              session.metadata.seats ??
              subscription.metadata?.seats ??
              "",
            interval: session.metadata.interval ?? "MONTHLY",
          },
        },
        { idempotencyKey: seatIdempotency(`checkout-meta:${subId}`) },
      );
    }
    await turnTaxOnForLaterInvoices(stripe, subId);
    subscription = await stripe.subscriptions.retrieve(subId);
    await syncSubscriptionToWorkspaceLocked(subscription, billingWorkspaceId);
    await setSeatsAbovePurchased(billingWorkspaceId, 0);
    await cancelOtherWorkspaceSubscriptions(stripe, billingWorkspaceId, subId);
  });
}

/** A 100% code skips tax on the $0 card page. Later invoices still need it. */
async function turnTaxOnForLaterInvoices(stripe: Stripe, subscriptionId: string) {
  try {
    const store = currentSeatOp();
    if (!store) throw new Error("Seat change is missing its billing lock.");
    await fenceCurrentSeatOp(store.billingWorkspaceId);
    await stripe.subscriptions.update(
      subscriptionId,
      { automatic_tax: { enabled: true } },
      { idempotencyKey: seatIdempotency(`tax-on:${subscriptionId}`) },
    );
  } catch (err) {
    console.error("[billing:tax-on]", err);
  }
}

export async function handleInvoicePaymentFailed(invoice: Stripe.Invoice) {
  const stripe = getStripe();
  if (!stripe) return;
  const subRef = invoice.parent?.subscription_details?.subscription
    ?? (invoice as { subscription?: string | { id: string } | null }).subscription;
  const subId =
    typeof subRef === "string" ? subRef : subRef && typeof subRef === "object" ? subRef.id : null;
  if (!subId) return;

  const subscription = await stripe.subscriptions.retrieve(subId);
  await syncSubscriptionToWorkspace(subscription);

  const workspaceId = subscription.metadata?.workspaceId;
  if (!workspaceId) return;

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      owner: {
        select: {
          email: true,
          username: true,
          nickname: true,
          emailBillingAlerts: true,
        },
      },
    },
  });
  if (!workspace?.owner.email || !workspace.owner.emailBillingAlerts) return;

  const mail = paymentFailedEmail({
    username: workspace.owner.username,
    workspaceName: workspace.name,
    graceDays: 3,
  });
  await sendEmail({
    to: workspace.owner.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  });

  await prisma.workspaceBilling.update({
    where: { workspaceId },
    data: {
      status: "PAST_DUE",
      lastInvoiceStatus: "failed",
      paymentGraceUntil: new Date(Date.now() + GRACE_MS),
    },
  });
}

export async function handleInvoicePaid(invoice: Stripe.Invoice) {
  const stripe = getStripe();
  if (!stripe) return;
  const subRef = invoice.parent?.subscription_details?.subscription
    ?? (invoice as { subscription?: string | { id: string } | null }).subscription;
  const subId =
    typeof subRef === "string" ? subRef : subRef && typeof subRef === "object" ? subRef.id : null;
  if (!subId) return;
  const subscription = await stripe.subscriptions.retrieve(subId);
  await syncSubscriptionToWorkspace(subscription);
  const workspaceId = subscription.metadata?.workspaceId;
  if (!workspaceId) return;
  await prisma.workspaceBilling.update({
    where: { workspaceId },
    data: {
      status: "ACTIVE",
      lastInvoiceStatus: "paid",
      paymentGraceUntil: null,
    },
  });
  const reason = (invoice as { billing_reason?: string | null }).billing_reason;
  if (reason === "subscription_cycle") {
    const { sendRenewalPaidMail } = await import("@/lib/renewal-mail");
    const amountPaid = (invoice as { amount_paid?: number | null }).amount_paid;
    await sendRenewalPaidMail({
      workspaceId,
      amountPaidCents: typeof amountPaid === "number" ? amountPaid : null,
    });
  }
}

const PLAN_RANK: Record<PlanId, number> = {
  FREE: 0,
  TEAM: 1,
  BUSINESS: 2,
  ENTERPRISE: 3,
};

async function cancelOtherWorkspaceSubscriptions(
  stripe: Stripe,
  workspaceId: string,
  keepSubscriptionId: string,
) {
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: { workspace: { select: { owner: { select: { stripeCustomerId: true } } } } },
  });
  const customerId = billing?.workspace.owner.stripeCustomerId;
  if (!customerId) return;
  const list = await stripe.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 100,
  });
  for (const sub of list.data) {
    if (sub.id === keepSubscriptionId) continue;
    const subWorkspaceId = sub.metadata?.workspaceId?.trim() ?? "";
    if (!subWorkspaceId) continue;
    if (subWorkspaceId !== workspaceId) {
      const { billingWorkspaceId: subBillingId } =
        await resolveBillingWorkspaceId(subWorkspaceId);
      if (subBillingId !== workspaceId) continue;
    }
    if (sub.status === "canceled" || sub.status === "incomplete_expired") continue;
    await fenceCurrentSeatOp(workspaceId);
    await stripe.subscriptions.cancel(sub.id, undefined, {
      idempotencyKey: seatIdempotency(`cancel-other:${sub.id}`),
    });
  }
}

async function priceForAmount(
  stripe: Stripe,
  productId: string,
  cents: number,
  interval: BillingInterval,
  metadata: Record<string, string>,
) {
  const listed = await stripe.prices.list({
    product: productId,
    active: true,
    limit: 100,
  });
  const existing = listed.data.find(
    (price) =>
      price.unit_amount === Math.max(cents, 0) &&
      price.recurring?.interval === stripeInterval(interval),
  );
  if (existing) return existing;
  const store = currentSeatOp();
  if (!store) throw new Error("Seat change is missing its billing lock.");
  await fenceCurrentSeatOp(store.billingWorkspaceId);
  return stripe.prices.create(
    {
      currency: "usd",
      unit_amount: Math.max(cents, 0),
      recurring: { interval: stripeInterval(interval) },
      product: productId,
      tax_behavior: "exclusive",
      metadata,
    },
    {
      idempotencyKey: seatIdempotency(
        `price:${productId}:${Math.max(cents, 0)}:${interval}`,
      ),
    },
  );
}

async function liveItemIsSeat(
  stripe: Stripe,
  itemId: string,
  seatProductId: string,
) {
  try {
    const item = await stripe.subscriptionItems.retrieve(itemId);
    const priceId = typeof item.price === "string" ? item.price : item.price?.id;
    if (!priceId) return false;
    const price = await stripe.prices.retrieve(priceId);
    const product =
      typeof price.product === "string" ? price.product : price.product?.id;
    return product === seatProductId || Boolean(price.metadata?.seats);
  } catch (error) {
    if (!stripeItemConfirmedMissing(error)) throw error;
    return false;
  }
}

async function adoptLiveSeatItem(opts: {
  stripe: Stripe;
  subscriptionId: string;
  seatProductId: string;
  storedId: string | null;
  billingWorkspaceId: string;
  fence: number;
  baseItemId?: string | null;
}) {
  const listed = await opts.stripe.subscriptionItems.list({
    subscription: opts.subscriptionId,
    limit: 100,
  });
  const seatItems: string[] = [];
  for (const item of listed.data) {
    if (opts.baseItemId && item.id === opts.baseItemId) continue;
    const priceId = typeof item.price === "string" ? item.price : item.price?.id;
    if (!priceId) continue;
    const price = await opts.stripe.prices.retrieve(priceId);
    const product =
      typeof price.product === "string" ? price.product : price.product?.id;
    if (product === opts.seatProductId || Boolean(price.metadata?.seats)) {
      seatItems.push(item.id);
    }
  }
  const storedLive =
    opts.storedId && listed.data.some((item) => item.id === opts.storedId)
      ? opts.storedId
      : null;
  const keep = storedLive ?? seatItems[0] ?? null;
  if (!keep) return null;
  for (const extraId of seatItems) {
    if (extraId === keep) continue;
    await assertSeatFence(opts.billingWorkspaceId, opts.fence);
    await fenceCurrentSeatOp(opts.billingWorkspaceId);
    await opts.stripe.subscriptionItems.del(
      extraId,
      { proration_behavior: "none" },
      { idempotencyKey: seatIdempotency(`dedupe:${extraId}`) },
    );
  }
  if (keep !== opts.storedId) {
    await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
      stripeSeatItemId: keep,
    });
  }
  return keep;
}

async function adoptLiveBaseItem(opts: {
  stripe: Stripe;
  subscriptionId: string;
  storedId: string | null;
  billingWorkspaceId: string;
  fence: number;
  interval: BillingInterval;
  plan: PlanId;
}) {
  const listed = await opts.stripe.subscriptionItems.list({
    subscription: opts.subscriptionId,
    limit: 100,
  });
  const baseAmounts = new Set(planBaseAmounts(opts.interval));
  const expected = baseFeeCents(opts.plan, opts.interval);
  const baseItems: string[] = [];
  for (const item of listed.data) {
    const priceId = typeof item.price === "string" ? item.price : item.price?.id;
    if (!priceId) continue;
    const price = await opts.stripe.prices.retrieve(priceId);
    if (price.metadata?.seats) continue;
    if (price.unit_amount === expected || baseAmounts.has(price.unit_amount ?? -1)) {
      baseItems.push(item.id);
    }
  }
  const storedLive =
    opts.storedId && listed.data.some((item) => item.id === opts.storedId)
      ? opts.storedId
      : null;
  const keep =
    storedLive ??
    baseItems.find((id) => id === opts.storedId) ??
    baseItems[0] ??
    null;
  if (keep && keep !== opts.storedId) {
    await writeBillingIfFence(opts.billingWorkspaceId, opts.fence, {
      stripeBaseItemId: keep,
    });
  }
  return keep;
}

/** Edit the workspace's one subscription. Decreases wait until period end. */
async function retargetFreeSeatProduct(
  stripe: Stripe,
  billing: {
    workspaceId: string;
    stripeSubscriptionId: string | null;
    stripeSeatItemId: string | null;
    stripeBaseItemId: string | null;
    seatQuantity: number;
    interval: string | null;
    taxUse: string;
  },
) {
  const itemId = billing.stripeSeatItemId ?? billing.stripeBaseItemId;
  if (!billing.stripeSubscriptionId || !itemId) return;
  const interval: BillingInterval = billing.interval === "YEARLY" ? "YEARLY" : "MONTHLY";
  const taxUse: TaxUse = billing.taxUse === "personal" ? "personal" : "business";
  const seatCents =
    interval === "YEARLY"
      ? seatPortionCents(billing.seatQuantity) * 10
      : seatPortionCents(billing.seatQuantity);
  if (seatCents <= 0) return;
  const seatProductId = await seatProduct(stripe, taxUse);
  const price = await priceForAmount(stripe, seatProductId, seatCents, interval, {
    workspaceId: billing.workspaceId,
    seats: String(billing.seatQuantity),
    taxUse,
  });
  await fenceCurrentSeatOp(billing.workspaceId);
  await stripe.subscriptionItems.update(
    itemId,
    {
      price: price.id,
      quantity: 1,
      proration_behavior: "none",
    },
    { idempotencyKey: seatIdempotency(`free-retarget:${itemId}`) },
  );
  await fenceCurrentSeatOp(billing.workspaceId);
  await stripe.subscriptions.update(
    billing.stripeSubscriptionId,
    {
      metadata: {
        workspaceId: billing.workspaceId,
        plan: "FREE",
        seats: String(billing.seatQuantity),
        interval,
        taxUse,
      },
    },
    { idempotencyKey: seatIdempotency(`free-meta:${billing.workspaceId}`) },
  );
}

/** Edit the workspace's one subscription. Decreases wait until period end. */
export async function applySubscriptionChange(opts: {
  workspaceId: string;
  nextPlan: PlanId;
  nextSeats: number;
  /** True when personal vs business changed and the current subscription must follow. */
  taxUseChanged?: boolean;
}) {
  return withBillingSeatSerialization(
    opts.workspaceId,
    async (billingWorkspaceId) =>
      applySubscriptionChangeLocked({ ...opts, workspaceId: billingWorkspaceId }),
    { plan: opts.nextPlan, seats: opts.nextSeats },
  );
}

async function applySubscriptionChangeLocked(opts: {
  workspaceId: string;
  nextPlan: PlanId;
  nextSeats: number;
  taxUseChanged?: boolean;
}) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured.");

  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: opts.workspaceId },
  });
  if (!billing?.stripeSubscriptionId) {
    return { mode: "checkout" as const };
  }

  if (opts.nextPlan === "FREE") {
    if (billing.plan !== "FREE") return { mode: "checkout" as const };
    const cap = PLANS.FREE.maxSeats ?? 10;
    const nextSeats = Math.min(cap, Math.max(0, opts.nextSeats));
    if (nextSeats > billing.seatQuantity) {
      await bumpSubscriptionSeats(opts.workspaceId, nextSeats);
    } else if (nextSeats < billing.seatQuantity) {
      await prisma.workspaceBilling.update({
        where: { workspaceId: opts.workspaceId },
        data: {
          pendingPlan: null,
          pendingSeatQuantity: nextSeats,
          pendingEffectiveAt: billing.currentPeriodEnd ?? new Date(),
        },
      });
      if (opts.taxUseChanged) await retargetFreeSeatProduct(stripe, billing);
    } else if (opts.taxUseChanged) {
      await retargetFreeSeatProduct(stripe, billing);
    }
    return { mode: "updated" as const };
  }

  const interval = billing.interval ?? "MONTHLY";
  const currentSeats = billing.seatQuantity;
  const planUp = PLAN_RANK[opts.nextPlan] > PLAN_RANK[billing.plan];
  const planDown = PLAN_RANK[opts.nextPlan] < PLAN_RANK[billing.plan];
  const seatsUp = opts.nextSeats > currentSeats;
  const seatsDown = opts.nextSeats < currentSeats;
  const periodEnd = billing.currentPeriodEnd ?? new Date();

  const activePlan = planUp ? opts.nextPlan : billing.plan;
  const activeSeats = seatsUp ? opts.nextSeats : currentSeats;

  const taxUse = billing.taxUse === "personal" ? "personal" : "business";

  if (planUp || seatsUp) {
    const baseProductId = await planProduct(stripe, activePlan, taxUse);
    const basePrice = await priceForAmount(
      stripe,
      baseProductId,
      baseFeeCents(activePlan, interval),
      interval,
      { workspaceId: opts.workspaceId, plan: activePlan },
    );
    const duplicateSeatBase =
      Boolean(billing.stripeBaseItemId) &&
      billing.stripeBaseItemId === billing.stripeSeatItemId;
    if (billing.stripeBaseItemId && !duplicateSeatBase) {
      await fenceCurrentSeatOp(opts.workspaceId);
      await stripe.subscriptionItems.update(
        billing.stripeBaseItemId,
        {
          price: basePrice.id,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: seatIdempotency("plan-base") },
      );
    } else {
      await fenceCurrentSeatOp(opts.workspaceId);
      const createdBase = await stripe.subscriptionItems.create(
        {
          subscription: billing.stripeSubscriptionId,
          price: basePrice.id,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: seatIdempotency("plan-base-create") },
      );
      const fence = currentSeatOp()?.fence;
      if (fence == null) {
        throw new Error("Seat change is missing its billing lock.");
      }
      await writeBillingIfFence(opts.workspaceId, fence, {
        stripeBaseItemId: createdBase.id,
      });
      billing.stripeBaseItemId = createdBase.id;
    }

    const seatCents =
      interval === "YEARLY"
        ? seatPortionCents(activeSeats) * 10
        : seatPortionCents(activeSeats);
    let currentSeatItemId = billing.stripeSeatItemId;
    if (seatCents <= 0 && currentSeatItemId) {
      await fenceCurrentSeatOp(opts.workspaceId);
      await stripe.subscriptionItems.del(
        currentSeatItemId,
        { proration_behavior: "create_prorations" },
        { idempotencyKey: seatIdempotency("plan-seat-del") },
      );
      currentSeatItemId = null;
    } else if (seatCents > 0) {
      const seatProductId = await seatProduct(stripe, taxUse);
      const seatPrice = await priceForAmount(
        stripe,
        seatProductId,
        seatCents,
        interval,
        { workspaceId: opts.workspaceId, seats: String(activeSeats) },
      );
      const latestSeat = await prisma.workspaceBilling.findUnique({
        where: { workspaceId: opts.workspaceId },
        select: {
          plan: true,
          stripeSeatItemId: true,
          stripeBaseItemId: true,
        },
      });
      const fence = currentSeatOp()?.fence;
      let liveSeatItemId = latestSeat ? seatItemId(latestSeat) : currentSeatItemId;
      if (fence != null) {
        liveSeatItemId = await adoptLiveSeatItem({
          stripe,
          subscriptionId: billing.stripeSubscriptionId,
          seatProductId,
          storedId: liveSeatItemId,
          billingWorkspaceId: opts.workspaceId,
          fence,
          baseItemId: latestSeat?.stripeBaseItemId ?? billing.stripeBaseItemId,
        });
      }
      if (
        liveSeatItemId &&
        liveSeatItemId !== (latestSeat?.stripeBaseItemId ?? billing.stripeBaseItemId)
      ) {
        await fenceCurrentSeatOp(opts.workspaceId);
        await stripe.subscriptionItems.update(
          liveSeatItemId,
          {
            price: seatPrice.id,
            quantity: 1,
            proration_behavior: "create_prorations",
          },
          { idempotencyKey: seatIdempotency("update") },
        );
        currentSeatItemId = liveSeatItemId;
      } else {
        await fenceCurrentSeatOp(opts.workspaceId);
        const item = await stripe.subscriptionItems.create(
          {
            subscription: billing.stripeSubscriptionId,
            price: seatPrice.id,
            quantity: 1,
            proration_behavior: "create_prorations",
          },
          { idempotencyKey: seatIdempotency("create") },
        );
        currentSeatItemId = item.id;
      }
    }

    await fenceCurrentSeatOp(opts.workspaceId);
    await stripe.subscriptions.update(
      billing.stripeSubscriptionId,
      {
        metadata: {
          workspaceId: opts.workspaceId,
          plan: activePlan,
          seats: String(activeSeats),
          interval,
          taxUse,
        },
      },
      { idempotencyKey: seatIdempotency("plan-meta") },
    );

    const fence = currentSeatOp()?.fence;
    if (fence != null) {
      await writeBillingIfFence(opts.workspaceId, fence, {
        seatQuantity: activeSeats,
        stripeSeatItemId: currentSeatItemId,
        plan: activePlan,
      });
    } else {
      throw new Error("Seat change is missing its billing lock.");
    }
  } else if (opts.taxUseChanged) {
    // Same plan and seats. Move the current items onto the personal or
    // business product without a charge today. The next invoice uses it.
    const baseProductId = await planProduct(stripe, activePlan, taxUse);
    const basePrice = await priceForAmount(
      stripe,
      baseProductId,
      baseFeeCents(activePlan, interval),
      interval,
      { workspaceId: opts.workspaceId, plan: activePlan, taxUse },
    );
    const taxDuplicateSeatBase =
      Boolean(billing.stripeBaseItemId) &&
      billing.stripeBaseItemId === billing.stripeSeatItemId;
    if (billing.stripeBaseItemId && !taxDuplicateSeatBase) {
      await fenceCurrentSeatOp(opts.workspaceId);
      await stripe.subscriptionItems.update(
        billing.stripeBaseItemId,
        {
          price: basePrice.id,
          quantity: 1,
          proration_behavior: "none",
        },
        { idempotencyKey: seatIdempotency("tax-base") },
      );
    }

    const seatCents =
      interval === "YEARLY"
        ? seatPortionCents(activeSeats) * 10
        : seatPortionCents(activeSeats);
    if (seatCents > 0 && billing.stripeSeatItemId) {
      const seatProductId = await seatProduct(stripe, taxUse);
      const seatPrice = await priceForAmount(
        stripe,
        seatProductId,
        seatCents,
        interval,
        {
          workspaceId: opts.workspaceId,
          seats: String(activeSeats),
          taxUse,
        },
      );
      await fenceCurrentSeatOp(opts.workspaceId);
      await stripe.subscriptionItems.update(
        billing.stripeSeatItemId,
        {
          price: seatPrice.id,
          quantity: 1,
          proration_behavior: "none",
        },
        { idempotencyKey: seatIdempotency("tax-seat") },
      );
    }

    await fenceCurrentSeatOp(opts.workspaceId);
    await stripe.subscriptions.update(
      billing.stripeSubscriptionId,
      {
        metadata: {
          workspaceId: opts.workspaceId,
          plan: activePlan,
          seats: String(activeSeats),
          interval,
          taxUse,
        },
      },
      { idempotencyKey: seatIdempotency("tax-meta") },
    );
  }

  const pending =
    planDown || seatsDown
      ? {
          pendingPlan: planDown ? opts.nextPlan : null,
          pendingSeatQuantity: seatsDown ? opts.nextSeats : null,
          pendingEffectiveAt: periodEnd,
        }
      : {
          pendingPlan: null,
          pendingSeatQuantity: null,
          pendingEffectiveAt: null,
        };

  const pendingFence = currentSeatOp()?.fence;
  if (pendingFence == null) {
    throw new Error("Seat change is missing its billing lock.");
  }
  await writeBillingIfFence(opts.workspaceId, pendingFence, pending);

  await cancelOtherWorkspaceSubscriptions(
    stripe,
    opts.workspaceId,
    billing.stripeSubscriptionId,
  );

  return { mode: "updated" as const };
}

/** Apply decreases that have reached the next payment date. */
export async function applyDueBillingChanges() {
  const now = new Date();
  const due = await prisma.workspaceBilling.findMany({
    where: {
      pendingEffectiveAt: { lte: now },
      OR: [
        { pendingPlan: { not: null } },
        { pendingSeatQuantity: { not: null } },
      ],
    },
  });

  let processed = 0;
  for (const billing of due) {
    try {
    await withBillingSeatSerialization(billing.workspaceId, async () => {
    const fresh = await prisma.workspaceBilling.findUnique({
      where: { id: billing.id },
    });
    if (
      !fresh ||
      !fresh.pendingEffectiveAt ||
      fresh.pendingEffectiveAt.getTime() > Date.now() ||
      (fresh.pendingPlan == null && fresh.pendingSeatQuantity == null)
    ) {
      return;
    }
    const nextPlan =
      fresh.pendingPlan && fresh.pendingPlan !== "FREE"
        ? fresh.pendingPlan
        : fresh.plan;
    const entitlements = await getWorkspaceEntitlements(fresh.workspaceId);
    const { countOrgPendingInvites } = await import("@/lib/entitlements");
    const pendingInvites = await countOrgPendingInvites(fresh.workspaceId);
    const occupied = entitlements.memberCount + pendingInvites;
    const pendingTarget = fresh.pendingSeatQuantity ?? fresh.seatQuantity;
    const nextSeats = Math.max(pendingTarget, occupied);
    const stripe = getStripe();
    if (fresh.stripeSubscriptionId && !stripe) {
      throw new Error("Stripe is not configured.");
    }
    if (nextPlan !== "FREE" && !fresh.stripeSubscriptionId && !compActive(fresh)) {
      throw new Error("Workspace has no paid subscription.");
    }
    const operationId = seatOperationStore.getStore()?.operationId;
    if (!operationId) {
      throw new Error("Seat change is missing its billing lock.");
    }
    const fence = seatOperationStore.getStore()?.fence;
    if (fence != null) {
      await assertSeatFence(fresh.workspaceId, fence);
      const leaseId = seatOperationStore.getStore()?.leaseOperationId;
      if (leaseId) await renewSeatLease(fresh.workspaceId, leaseId, fence);
    }
    if (stripe && fresh.stripeSubscriptionId && nextPlan !== "FREE") {
      const interval = fresh.interval ?? "MONTHLY";
      const dueTaxUse = fresh.taxUse === "personal" ? "personal" : "business";
      const baseProductId = await planProduct(stripe, nextPlan, dueTaxUse);
      const basePrice = await priceForAmount(
        stripe,
        baseProductId,
        baseFeeCents(nextPlan, interval),
        interval,
        { workspaceId: fresh.workspaceId, plan: nextPlan },
      );
      const dueDuplicateSeatBase =
        Boolean(fresh.stripeBaseItemId) &&
        fresh.stripeBaseItemId === fresh.stripeSeatItemId;
      if (fresh.stripeBaseItemId && !dueDuplicateSeatBase) {
        if (fence != null) {
          await assertSeatFence(fresh.workspaceId, fence);
          const leaseId = seatOperationStore.getStore()?.leaseOperationId;
          if (leaseId) await renewSeatLease(fresh.workspaceId, leaseId, fence);
        }
        await fenceCurrentSeatOp(fresh.workspaceId);
        await stripe.subscriptionItems.update(
          fresh.stripeBaseItemId,
          {
            price: basePrice.id,
            quantity: 1,
            proration_behavior: "none",
          },
          { idempotencyKey: `seats:${operationId}:base` },
        );
      } else {
        await fenceCurrentSeatOp(fresh.workspaceId);
        const createdBase = await stripe.subscriptionItems.create(
          {
            subscription: fresh.stripeSubscriptionId,
            price: basePrice.id,
            quantity: 1,
            proration_behavior: "none",
          },
          { idempotencyKey: `seats:${operationId}:base-create` },
        );
        if (fence == null) {
          throw new Error("Seat change is missing its billing lock.");
        }
        await writeBillingIfFence(fresh.workspaceId, fence, {
          stripeBaseItemId: createdBase.id,
        });
        fresh.stripeBaseItemId = createdBase.id;
      }
      const seatCents =
        interval === "YEARLY"
          ? seatPortionCents(nextSeats) * 10
          : seatPortionCents(nextSeats);
      if (seatCents <= 0 && fresh.stripeSeatItemId) {
        await fenceCurrentSeatOp(fresh.workspaceId);
        await stripe.subscriptionItems.del(
          fresh.stripeSeatItemId,
          { proration_behavior: "none" },
          { idempotencyKey: `seats:${operationId}:del` },
        );
      } else if (seatCents > 0) {
        const seatProductId = await seatProduct(stripe, dueTaxUse);
        const seatPrice = await priceForAmount(
          stripe,
          seatProductId,
          seatCents,
          interval,
          { workspaceId: fresh.workspaceId, seats: String(nextSeats) },
        );
        const latestSeat = await prisma.workspaceBilling.findUnique({
          where: { workspaceId: fresh.workspaceId },
          select: {
            plan: true,
            stripeSeatItemId: true,
            stripeBaseItemId: true,
          },
        });
        let liveSeatItemId = latestSeat ? seatItemId(latestSeat) : null;
        if (fence != null) {
          liveSeatItemId = await adoptLiveSeatItem({
            stripe,
            subscriptionId: fresh.stripeSubscriptionId,
            seatProductId,
            storedId: liveSeatItemId,
            billingWorkspaceId: fresh.workspaceId,
            fence,
            baseItemId: latestSeat?.stripeBaseItemId ?? fresh.stripeBaseItemId,
          });
        }
        if (liveSeatItemId) {
          await fenceCurrentSeatOp(fresh.workspaceId);
          await stripe.subscriptionItems.update(
            liveSeatItemId,
            {
              price: seatPrice.id,
              quantity: 1,
              proration_behavior: "none",
            },
            { idempotencyKey: `seats:${operationId}:update` },
          );
        } else {
          await fenceCurrentSeatOp(fresh.workspaceId);
          const item = await stripe.subscriptionItems.create(
            {
              subscription: fresh.stripeSubscriptionId,
              price: seatPrice.id,
              quantity: 1,
              proration_behavior: "none",
            },
            { idempotencyKey: `seats:${operationId}:create` },
          );
          if (fence == null) {
            throw new Error("Seat change is missing its billing lock.");
          }
          await writeBillingIfFence(fresh.workspaceId, fence, {
            stripeSeatItemId: item.id,
          });
        }
      }
    } else if (stripe && fresh.stripeSubscriptionId && fresh.plan === "FREE") {
      const freeSeatCents = seatPortionCents(nextSeats);
      if (freeSeatCents <= 0) {
        await fenceCurrentSeatOp(fresh.workspaceId);
        await stripe.subscriptions.cancel(fresh.stripeSubscriptionId, undefined, {
          idempotencyKey: `seats:${operationId}:free-cancel`,
        });
      } else {
        const itemId = fresh.stripeSeatItemId;
        if (itemId) {
          const interval = fresh.interval ?? "MONTHLY";
          const dueTaxUse = fresh.taxUse === "personal" ? "personal" : "business";
          const amount =
            interval === "YEARLY" ? freeSeatCents * 10 : freeSeatCents;
          const seatProductId = await seatProduct(stripe, dueTaxUse);
          const seatPrice = await priceForAmount(
            stripe,
            seatProductId,
            amount,
            interval,
            { workspaceId: fresh.workspaceId, seats: String(nextSeats) },
          );
          await fenceCurrentSeatOp(fresh.workspaceId);
          await stripe.subscriptionItems.update(
            itemId,
            {
              price: seatPrice.id,
              quantity: 1,
              proration_behavior: "none",
            },
            { idempotencyKey: `seats:${operationId}:free-update` },
          );
        }
      }
    }

    const releasedFreeSeats =
      fresh.plan === "FREE" && seatPortionCents(nextSeats) <= 0;
    const latestAfter = await prisma.workspaceBilling.findUnique({
      where: { id: fresh.id },
    });
    const cleared = await prisma.workspaceBilling.updateMany({
      where: {
        id: fresh.id,
        pendingPlan: fresh.pendingPlan,
        pendingSeatQuantity: fresh.pendingSeatQuantity,
        pendingEffectiveAt: fresh.pendingEffectiveAt,
        ...(fence != null ? { seatSyncFence: fence } : {}),
      },
      data: {
        plan: nextPlan === "FREE" ? fresh.plan : nextPlan,
        seatQuantity: nextSeats,
        pendingPlan: null,
        pendingSeatQuantity: null,
        pendingEffectiveAt: null,
        stripeSeatItemId:
          releasedFreeSeats || nextSeats <= 5
            ? null
            : (latestAfter?.stripeSeatItemId ?? fresh.stripeSeatItemId),
        ...(releasedFreeSeats
          ? {
              stripeSubscriptionId: null,
              stripeBaseItemId: null,
              interval: null,
            }
          : {}),
      },
    });
    if (cleared.count !== 1) {
      throw new Error("Seat change was overtaken.");
    }
    if (fresh.pendingSeatQuantity != null) {
      await setSeatsAbovePurchased(fresh.workspaceId, nextSeats - pendingTarget);
    }
    if (stripe && fresh.stripeSubscriptionId && !releasedFreeSeats) {
      await fenceCurrentSeatOp(fresh.workspaceId);
      await stripe.subscriptions.update(
        fresh.stripeSubscriptionId,
        {
          metadata: {
            workspaceId: fresh.workspaceId,
            plan: nextPlan === "FREE" ? "FREE" : nextPlan,
            seats: String(nextSeats),
            interval: fresh.interval ?? "MONTHLY",
          },
        },
        { idempotencyKey: `seats:${operationId}:meta` },
      );
    }
    processed += 1;
    }, {
      plan: billing.pendingPlan ?? billing.plan,
      seats: billing.pendingSeatQuantity ?? billing.seatQuantity,
      taxUse: billing.taxUse,
      coupon: billing.stripeCouponId,
    });
    } catch (error) {
      console.error("[billing:due]", billing.workspaceId, error);
    }
  }
  return processed;
}

/** Schedule unused seats to leave the next bill when auto-close is on. */
export async function scheduleAutoCloseSeats() {
  const rows = await prisma.workspaceBilling.findMany({
    where: {
      autoCloseEmptySeats: true,
      plan: { not: "FREE" },
      pendingSeatQuantity: null,
      currentPeriodEnd: { not: null },
    },
    select: {
      workspaceId: true,
      seatQuantity: true,
      currentPeriodEnd: true,
      workspace: { select: { _count: { select: { memberships: true } } } },
    },
  });
  let scheduled = 0;
  for (const row of rows) {
    if (row.currentPeriodEnd) {
      try {
        await withBillingSeatSerialization(row.workspaceId, async () => {
          await fenceCurrentSeatOp(row.workspaceId);
          const fresh = await prisma.workspaceBilling.findUnique({
            where: { workspaceId: row.workspaceId },
            select: {
              seatQuantity: true,
              currentPeriodEnd: true,
              pendingSeatQuantity: true,
              autoCloseEmptySeats: true,
              plan: true,
            },
          });
          if (
            !fresh?.autoCloseEmptySeats ||
            fresh.plan === "FREE" ||
            fresh.pendingSeatQuantity != null ||
            !fresh.currentPeriodEnd
          ) {
            return;
          }
          const entitlements = await getWorkspaceEntitlements(row.workspaceId);
          const target = entitlements.memberCount;
          if (target >= fresh.seatQuantity) return;
          const fence = currentSeatOp()?.fence;
          if (fence == null) {
            throw new Error("Seat change is missing its billing lock.");
          }
          await writeBillingIfFence(row.workspaceId, fence, {
            pendingSeatQuantity: target,
            pendingEffectiveAt: fresh.currentPeriodEnd,
          });
        });
        scheduled += 1;
      } catch (error) {
        console.error("[billing:autoclose]", row.workspaceId, error);
      }
    }
  }
  return scheduled;
}
