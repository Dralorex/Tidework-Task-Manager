import "server-only";
import type Stripe from "stripe";
import { prisma } from "@/lib/db";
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
      await stripe.products.update(found.id, { tax_code: taxCode });
    }
    return found.id;
  }
  const created = await stripe.products.create({
    name,
    metadata,
    tax_code: taxCode,
  });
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

  const seats = Math.max(opts.seats, 5);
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

  const plan =
    parsePlanId(subscription.metadata?.plan) ??
    (subscription.status === "canceled" ? "FREE" : null);
  if (!plan && subscription.status !== "canceled") {
    console.warn("[billing] subscription missing plan metadata", subscription.id);
    return;
  }

  const seats = Math.max(
    5,
    Number.parseInt(subscription.metadata?.seats ?? "5", 10) || 5,
  );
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

  const items = subscription.items.data;
  const keepingFreeSeats =
    (plan ?? "FREE") === "FREE" &&
    status !== "CANCELED" &&
    status !== "UNPAID" &&
    seats > SEAT_FREE_INCLUDED;
  const baseItem = keepingFreeSeats ? null : (items[0]?.id ?? null);
  const seatItem = keepingFreeSeats
    ? (items[0]?.id ?? null)
    : (items[1]?.id ?? null);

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
  const freeCap = PLANS.FREE.maxSeats ?? 10;
  const storedSeats =
    effectivePlan === "FREE"
      ? status === "CANCELED" || status === "UNPAID"
        ? SEAT_FREE_INCLUDED
        : Math.min(freeCap, Math.max(SEAT_FREE_INCLUDED, seats))
      : seats;

  const existing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: { compAllPlans: true, discountEndsAt: true },
  });
  const timedDiscount = Boolean(
    existing?.discountEndsAt && existing.discountEndsAt.getTime() > Date.now(),
  );
  if (existing?.compAllPlans && !timedDiscount) {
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

  await prisma.workspaceBilling.upsert({
    where: { workspaceId },
    create: {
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
    },
    update: {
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
      ...(status === "ACTIVE"
        ? { paymentGraceUntil: null, lastInvoiceStatus: "paid" }
        : {}),
      ...(status === "PAST_DUE"
        ? { paymentGraceUntil: new Date(Date.now() + GRACE_MS) }
        : {}),
    },
  });
}

type SeatBillingRow = {
  plan: PlanId;
  interval: BillingInterval | null;
  seatQuantity: number;
  stripeSubscriptionId: string | null;
  stripeBaseItemId: string | null;
  stripeSeatItemId: string | null;
  taxUse: string | null;
  compAllPlans: boolean;
};

async function withWorkspaceSeatLock<T>(
  workspaceId: string,
  fn: (tx: {
    $executeRaw: typeof prisma.$executeRaw;
    workspaceBilling: typeof prisma.workspaceBilling;
  }) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
    await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    return fn(tx);
  }, { timeout: 30_000, maxWait: 10_000 });
}

function seatItemId(billing: SeatBillingRow) {
  return billing.plan === "FREE"
    ? billing.stripeSeatItemId ?? billing.stripeBaseItemId
    : billing.stripeSeatItemId;
}

async function syncStripeSeatsFromBilling(opts: {
  workspaceId: string;
  billing: SeatBillingRow;
  seats: number;
  writeSeatQuantity: boolean;
  tx: {
    workspaceBilling: typeof prisma.workspaceBilling;
  };
}) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured.");
  if (!opts.billing.stripeSubscriptionId) {
    throw new Error("Workspace has no paid subscription.");
  }
  if (!opts.billing.interval) throw new Error("Missing billing interval.");

  const seats = Math.max(opts.seats, 5);
  const seatCents =
    opts.billing.interval === "YEARLY"
      ? seatPortionCents(seats) * 10
      : seatPortionCents(seats);
  const taxUse = opts.billing.taxUse === "personal" ? "personal" : "business";
  const seatProductId = await seatProduct(stripe, taxUse);
  const idempotencyKey = `seats:${opts.workspaceId}:${seats}:${seatItemId(opts.billing) ?? "none"}`;
  const price = await stripe.prices.create(
    {
      currency: "usd",
      unit_amount: Math.max(seatCents, 0),
      recurring: {
        interval: opts.billing.interval === "YEARLY" ? "year" : "month",
      },
      product: seatProductId,
      tax_behavior: "exclusive",
      metadata: { workspaceId: opts.workspaceId, seats: String(seats) },
    },
    { idempotencyKey: `${idempotencyKey}:price` },
  );

  const latest = await opts.tx.workspaceBilling.findUnique({
    where: { workspaceId: opts.workspaceId },
  });
  if (!latest) throw new Error("Workspace billing is missing.");
  const existingSeatItemId = seatItemId(latest);

  if (existingSeatItemId) {
    if (seatCents <= 0) {
      await stripe.subscriptionItems.del(
        existingSeatItemId,
        { proration_behavior: "create_prorations" },
        { idempotencyKey: `${idempotencyKey}:del` },
      );
      await opts.tx.workspaceBilling.update({
        where: { workspaceId: opts.workspaceId },
        data: {
          ...(opts.writeSeatQuantity ? { seatQuantity: seats } : {}),
          stripeSeatItemId: null,
          ...(latest.plan === "FREE" ? { stripeBaseItemId: null } : {}),
        },
      });
    } else {
      await stripe.subscriptionItems.update(
        existingSeatItemId,
        {
          price: price.id,
          quantity: 1,
          proration_behavior: "create_prorations",
        },
        { idempotencyKey: `${idempotencyKey}:update` },
      );
      if (opts.writeSeatQuantity) {
        await opts.tx.workspaceBilling.update({
          where: { workspaceId: opts.workspaceId },
          data: { seatQuantity: seats },
        });
      }
    }
  } else if (seatCents > 0) {
    const item = await stripe.subscriptionItems.create(
      {
        subscription: opts.billing.stripeSubscriptionId,
        price: price.id,
        quantity: 1,
        proration_behavior: "create_prorations",
      },
      { idempotencyKey: `${idempotencyKey}:create` },
    );
    await opts.tx.workspaceBilling.update({
      where: { workspaceId: opts.workspaceId },
      data: {
        ...(opts.writeSeatQuantity ? { seatQuantity: seats } : {}),
        stripeSeatItemId: item.id,
      },
    });
  } else if (opts.writeSeatQuantity) {
    await opts.tx.workspaceBilling.update({
      where: { workspaceId: opts.workspaceId },
      data: { seatQuantity: seats },
    });
  }

  await stripe.subscriptions.update(
    opts.billing.stripeSubscriptionId,
    {
      metadata: {
        workspaceId: opts.workspaceId,
        plan: opts.billing.plan,
        seats: String(seats),
        interval: opts.billing.interval,
      },
    },
    { idempotencyKey: `${idempotencyKey}:meta` },
  );
}

/** Increase billed seats on an existing paid subscription (prorates). */
export async function bumpSubscriptionSeats(
  workspaceId: string,
  newSeats: number,
) {
  await withWorkspaceSeatLock(workspaceId, async (tx) => {
    const billing = await tx.workspaceBilling.findUnique({
      where: { workspaceId },
    });
    if (!billing) throw new Error("Workspace billing is missing.");
    const seats = Math.max(newSeats, billing.seatQuantity, 5);
    if (billing.compAllPlans) {
      const max = PLANS[billing.plan].maxSeats;
      if (max != null && seats > max) {
        throw new Error(`${PLANS[billing.plan].name} allows up to ${max} seats.`);
      }
      await tx.workspaceBilling.update({
        where: { workspaceId },
        data: { seatQuantity: seats },
      });
      return;
    }
    await syncStripeSeatsFromBilling({
      workspaceId,
      billing,
      seats,
      writeSeatQuantity: true,
      tx,
    });
  });
}

/** Set Stripe seats to the current DB quantity. Errors surface; never fake success. */
export async function reconcileSubscriptionSeatsToDb(workspaceId: string) {
  await withWorkspaceSeatLock(workspaceId, async (tx) => {
    const billing = await tx.workspaceBilling.findUnique({
      where: { workspaceId },
    });
    if (!billing) throw new Error("Workspace billing is missing.");
    if (billing.compAllPlans) return;
    await syncStripeSeatsFromBilling({
      workspaceId,
      billing,
      seats: billing.seatQuantity,
      writeSeatQuantity: false,
      tx,
    });
  });
}

/** Compensation helper: drop only this invite's bump, then reconcile Stripe to DB. */
export async function decrementSeatBumpAndReconcile(
  workspaceId: string,
  bumpedBy: number,
) {
  await withWorkspaceSeatLock(workspaceId, async (tx) => {
    const billing = await tx.workspaceBilling.findUnique({
      where: { workspaceId },
      select: { seatQuantity: true },
    });
    if (!billing) throw new Error("Workspace billing is missing.");
    const restored = Math.max(5, billing.seatQuantity - bumpedBy);
    await tx.workspaceBilling.update({
      where: { workspaceId },
      data: { seatQuantity: restored },
    });
  });
  await reconcileSubscriptionSeatsToDb(workspaceId);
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
  // Ensure metadata from session if Stripe didn't copy it.
  if (!subscription.metadata?.workspaceId && session.metadata?.workspaceId) {
    subscription = await stripe.subscriptions.update(subId, {
      metadata: {
        workspaceId: session.metadata.workspaceId,
        plan: session.metadata.plan ?? "",
        seats: session.metadata.seats ?? "5",
        interval: session.metadata.interval ?? "MONTHLY",
      },
    });
  }
  await turnTaxOnForLaterInvoices(stripe, subId);
  subscription = await stripe.subscriptions.retrieve(subId);
  await syncSubscriptionToWorkspace(subscription);
  const workspaceId = subscription.metadata?.workspaceId;
  if (workspaceId) {
    await cancelOtherWorkspaceSubscriptions(stripe, workspaceId, subId);
  }
}

/** A 100% code skips tax on the $0 card page. Later invoices still need it. */
async function turnTaxOnForLaterInvoices(stripe: Stripe, subscriptionId: string) {
  try {
    await stripe.subscriptions.update(subscriptionId, {
      automatic_tax: { enabled: true },
    });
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
    if (sub.metadata?.workspaceId !== workspaceId) continue;
    if (sub.status === "canceled" || sub.status === "incomplete_expired") continue;
    await stripe.subscriptions.cancel(sub.id);
  }
}

async function priceForAmount(
  stripe: Stripe,
  productId: string,
  cents: number,
  interval: BillingInterval,
  metadata: Record<string, string>,
) {
  return stripe.prices.create({
    currency: "usd",
    unit_amount: Math.max(cents, 0),
    recurring: { interval: stripeInterval(interval) },
    product: productId,
    tax_behavior: "exclusive",
    metadata,
  });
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
  await stripe.subscriptionItems.update(itemId, {
    price: price.id,
    proration_behavior: "none",
  });
  await stripe.subscriptions.update(billing.stripeSubscriptionId, {
    metadata: {
      workspaceId: billing.workspaceId,
      plan: "FREE",
      seats: String(billing.seatQuantity),
      interval,
      taxUse,
    },
  });
}

/** Edit the workspace's one subscription. Decreases wait until period end. */
export async function applySubscriptionChange(opts: {
  workspaceId: string;
  nextPlan: PlanId;
  nextSeats: number;
  /** True when personal vs business changed and the current subscription must follow. */
  taxUseChanged?: boolean;
}) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured.");

  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: opts.workspaceId },
  });
  if (
    !billing?.stripeSubscriptionId ||
    (billing.plan === "FREE" && opts.nextPlan !== "FREE")
  ) {
    return { mode: "checkout" as const };
  }

  if (opts.nextPlan === "FREE") {
    if (billing.plan !== "FREE") return { mode: "checkout" as const };
    const cap = PLANS.FREE.maxSeats ?? 10;
    const nextSeats = Math.min(cap, Math.max(SEAT_FREE_INCLUDED, opts.nextSeats));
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
    if (billing.stripeBaseItemId) {
      await stripe.subscriptionItems.update(billing.stripeBaseItemId, {
        price: basePrice.id,
        proration_behavior: "create_prorations",
      });
    }

    const seatCents =
      interval === "YEARLY"
        ? seatPortionCents(activeSeats) * 10
        : seatPortionCents(activeSeats);
    let seatItemId = billing.stripeSeatItemId;
    if (seatCents > 0) {
      const seatProductId = await seatProduct(stripe, taxUse);
      const seatPrice = await priceForAmount(
        stripe,
        seatProductId,
        seatCents,
        interval,
        { workspaceId: opts.workspaceId, seats: String(activeSeats) },
      );
      if (seatItemId) {
        await stripe.subscriptionItems.update(seatItemId, {
          price: seatPrice.id,
          proration_behavior: "create_prorations",
        });
      } else {
        const item = await stripe.subscriptionItems.create({
          subscription: billing.stripeSubscriptionId,
          price: seatPrice.id,
          quantity: 1,
          proration_behavior: "create_prorations",
        });
        seatItemId = item.id;
      }
    }

    await stripe.subscriptions.update(billing.stripeSubscriptionId, {
      metadata: {
        workspaceId: opts.workspaceId,
        plan: activePlan,
        seats: String(activeSeats),
        interval,
        taxUse,
      },
    });

    await prisma.workspaceBilling.update({
      where: { workspaceId: opts.workspaceId },
      data: {
        plan: activePlan,
        seatQuantity: activeSeats,
        stripeSeatItemId: seatItemId,
      },
    });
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
    if (billing.stripeBaseItemId) {
      await stripe.subscriptionItems.update(billing.stripeBaseItemId, {
        price: basePrice.id,
        proration_behavior: "none",
      });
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
      await stripe.subscriptionItems.update(billing.stripeSeatItemId, {
        price: seatPrice.id,
        proration_behavior: "none",
      });
    }

    await stripe.subscriptions.update(billing.stripeSubscriptionId, {
      metadata: {
        workspaceId: opts.workspaceId,
        plan: activePlan,
        seats: String(activeSeats),
        interval,
        taxUse,
      },
    });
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

  await prisma.workspaceBilling.update({
    where: { workspaceId: opts.workspaceId },
    data: pending,
  });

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
    const nextPlan =
      billing.pendingPlan && billing.pendingPlan !== "FREE"
        ? billing.pendingPlan
        : billing.plan;
    const nextSeats = billing.pendingSeatQuantity ?? billing.seatQuantity;
    const stripe = getStripe();
    if (stripe && billing.stripeSubscriptionId && nextPlan !== "FREE") {
      const interval = billing.interval ?? "MONTHLY";
      const dueTaxUse = billing.taxUse === "personal" ? "personal" : "business";
      const baseProductId = await planProduct(stripe, nextPlan, dueTaxUse);
      const basePrice = await priceForAmount(
        stripe,
        baseProductId,
        baseFeeCents(nextPlan, interval),
        interval,
        { workspaceId: billing.workspaceId, plan: nextPlan },
      );
      if (billing.stripeBaseItemId) {
        await stripe.subscriptionItems.update(billing.stripeBaseItemId, {
          price: basePrice.id,
          proration_behavior: "none",
        });
      }
      const seatCents =
        interval === "YEARLY"
          ? seatPortionCents(nextSeats) * 10
          : seatPortionCents(nextSeats);
      if (billing.stripeSeatItemId) {
        if (seatCents <= 0) {
          await stripe.subscriptionItems.del(billing.stripeSeatItemId, {
            proration_behavior: "none",
          });
        } else {
          const seatProductId = await seatProduct(stripe, dueTaxUse);
          const seatPrice = await priceForAmount(
            stripe,
            seatProductId,
            seatCents,
            interval,
            { workspaceId: billing.workspaceId, seats: String(nextSeats) },
          );
          await stripe.subscriptionItems.update(billing.stripeSeatItemId, {
            price: seatPrice.id,
            proration_behavior: "none",
          });
        }
      }
      await stripe.subscriptions.update(billing.stripeSubscriptionId, {
        metadata: {
          workspaceId: billing.workspaceId,
          plan: nextPlan,
          seats: String(nextSeats),
          interval,
        },
      });
    } else if (stripe && billing.stripeSubscriptionId && billing.plan === "FREE") {
      const freeSeatCents = seatPortionCents(nextSeats);
      if (freeSeatCents <= 0) {
        await stripe.subscriptions.cancel(billing.stripeSubscriptionId);
      } else {
        const itemId = billing.stripeSeatItemId ?? billing.stripeBaseItemId;
        if (itemId) {
          const interval = billing.interval ?? "MONTHLY";
          const dueTaxUse = billing.taxUse === "personal" ? "personal" : "business";
          const amount =
            interval === "YEARLY" ? freeSeatCents * 10 : freeSeatCents;
          const seatProductId = await seatProduct(stripe, dueTaxUse);
          const seatPrice = await priceForAmount(
            stripe,
            seatProductId,
            amount,
            interval,
            { workspaceId: billing.workspaceId, seats: String(nextSeats) },
          );
          await stripe.subscriptionItems.update(itemId, {
            price: seatPrice.id,
            proration_behavior: "none",
          });
        }
      }
    }

    const releasedFreeSeats =
      billing.plan === "FREE" && seatPortionCents(nextSeats) <= 0;
    await prisma.workspaceBilling.update({
      where: { id: billing.id },
      data: {
        plan: nextPlan === "FREE" ? billing.plan : nextPlan,
        seatQuantity: releasedFreeSeats ? SEAT_FREE_INCLUDED : nextSeats,
        pendingPlan: null,
        pendingSeatQuantity: null,
        pendingEffectiveAt: null,
        stripeSeatItemId:
          releasedFreeSeats || nextSeats <= 5 ? null : billing.stripeSeatItemId,
        ...(releasedFreeSeats
          ? {
              stripeSubscriptionId: null,
              stripeBaseItemId: null,
              interval: null,
            }
          : {}),
      },
    });
    processed += 1;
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
    const target = Math.max(row.workspace._count.memberships, 5);
    if (target < row.seatQuantity && row.currentPeriodEnd) {
      await prisma.workspaceBilling.update({
        where: { workspaceId: row.workspaceId },
        data: {
          pendingSeatQuantity: target,
          pendingEffectiveAt: row.currentPeriodEnd,
        },
      });
      scheduled += 1;
    }
  }
  return scheduled;
}
