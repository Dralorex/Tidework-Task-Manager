"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppBaseUrl } from "@/lib/mail";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import { isOwnerOnlyAction, requireMembership } from "@/lib/permissions";
import {
  applySubscriptionChange,
  setSeatsAbovePurchased,
  createCheckoutSubscription,
  withBillingSeatSerialization,
} from "@/lib/billing-sync";
import {
  billingChargeTiming,
  coveredByPlanCode,
  quoteBillingChange,
} from "@/lib/billing-quote";
import { estimateTaxCents } from "@/lib/billing-tax";
import { isVatCountry, normalizeCountry, parseTaxUse } from "@/lib/tax-place";
import { siblingWorkspaces } from "@/lib/enterprise-workspaces";
import { discountedCents, discountMonthsLeft, percentDiscountActive } from "@/lib/promo-code";
import {
  redeemAllPlansCode,
  replaceExpiredCheckoutCoupon,
  stripeCouponForCheckout,
} from "@/lib/promo-codes";
import {
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
import {
  checkoutQuoteError,
  checkoutSeatError,
  formatUsdFromCents,
  parsePlanId,
  SEAT_FREE_INCLUDED,
  seatPortionCents,
  totalPeriodCents,
  type BillingInterval,
  type PlanId,
  PLANS,
} from "@/lib/plans";

export type BillingActionResult =
  | {
      ok: true;
      customerId?: string;
      url?: string;
      message?: string;
    }
  | { ok: false; error: string };

async function requireOwner(workspaceId: string) {
  const user = await requireUser();
  const membership = await requireMembership(workspaceId, user.id);
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  if (billingWorkspaceId !== workspaceId) {
    const masterMembership = await prisma.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId: billingWorkspaceId, userId: user.id },
      },
    });
    if (!masterMembership) throw new Error("OWNER_ONLY");
    if (isOwnerOnlyAction(masterMembership.role)) return user;
    if (masterMembership.role === "ADMIN") return user;
    throw new Error("OWNER_ONLY");
  }
  if (isOwnerOnlyAction(membership.role)) return user;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organization: { select: { masterWorkspaceId: true } },
    },
  });
  if (
    membership.role === "ADMIN" &&
    workspace?.organization?.masterWorkspaceId === workspaceId
  ) {
    return user;
  }
  throw new Error("OWNER_ONLY");
}

const BILLING_OWNER_ERROR =
  "Only the workspace owner or org master admin can manage billing.";

/**
 * Create or return the Stripe Customer linked to this user.
 * Owner-only when workspaceId is provided.
 */
export async function ensureStripeCustomerAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  if (!isStripeConfigured()) {
    return { ok: false, error: "Stripe is not configured." };
  }
  const stripe = getStripe();
  if (!stripe) return { ok: false, error: "Stripe is not configured." };

  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "").trim();

  if (workspaceId) {
    try {
      await requireOwner(workspaceId);
    } catch {
      return { ok: false, error: BILLING_OWNER_ERROR };
    }
  }

  return liveStripeCustomerId(user.id);
}

/**
 * Return a customer that exists on the current Stripe account.
 * A saved id from test mode, or a deleted customer, is replaced.
 * Reads the row from the database so a request-cached user cannot
 * keep handing back the missing id.
 */
async function liveStripeCustomerId(
  userId: string,
): Promise<BillingActionResult> {
  const stripe = getStripe();
  if (!stripe) return { ok: false, error: "Stripe is not configured." };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      nickname: true,
      username: true,
      stripeCustomerId: true,
    },
  });
  if (!user) return { ok: false, error: "Account not found." };

  if (user.stripeCustomerId) {
    try {
      const existing = await stripe.customers.retrieve(user.stripeCustomerId);
      if (!("deleted" in existing && existing.deleted)) {
        return { ok: true, customerId: existing.id };
      }
    } catch (err) {
      const message = stripeErrorMessage(err);
      if (!missingStripeResource(message, "customer")) {
        return { ok: true, customerId: user.stripeCustomerId };
      }
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { stripeCustomerId: null },
    });
  }

  try {
    const customer = await stripe.customers.create({
      email: user.email ?? undefined,
      name: user.nickname || user.username,
      metadata: { rowgonUserId: user.id },
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { stripeCustomerId: customer.id },
    });
    return { ok: true, customerId: customer.id };
  } catch (err) {
    const message = stripeErrorMessage(err);
    console.error("[billing:customer]", message);
    return { ok: false, error: message };
  }
}

export async function createBillingPortalSessionAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  if (!isStripeConfigured()) {
    return { ok: false, error: "Stripe is not configured." };
  }
  const stripe = getStripe();
  if (!stripe) return { ok: false, error: "Stripe is not configured." };

  const workspaceId = String(formData.get("workspaceId") ?? "").trim();
  let user;
  try {
    user = workspaceId
      ? await requireOwner(workspaceId)
      : await requireUser();
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }

  const created = await liveStripeCustomerId(user.id);
  if (!created.ok || !created.customerId) {
    return {
      ok: false,
      error: created.ok ? "Could not create Stripe customer." : created.error,
    };
  }
  const customerId = created.customerId;

  const returnPath = workspaceId ? `/app/w/${workspaceId}` : "/app";
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${getAppBaseUrl()}${returnPath}`,
  });

  return { ok: true, url: session.url, customerId };
}

/**
 * Start Stripe Checkout to upgrade a workspace to Team / Business / Enterprise.
 */
export async function startWorkspaceCheckoutAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  if (!isStripeConfigured()) {
    return { ok: false, error: "Stripe is not configured." };
  }

  const workspaceId = String(formData.get("workspaceId") ?? "").trim();
  const planRaw = String(formData.get("plan") ?? "").trim();
  const intervalRaw = String(formData.get("interval") ?? "MONTHLY").trim();
  const plan = parsePlanId(planRaw);
  if (!workspaceId || !plan || plan === "FREE") {
    return { ok: false, error: "Pick a paid plan for this workspace." };
  }
  const interval: BillingInterval =
    intervalRaw.toUpperCase() === "YEARLY" ? "YEARLY" : "MONTHLY";

  let user;
  try {
    user = await requireOwner(workspaceId);
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }

  const ent = await getWorkspaceEntitlements(workspaceId);
  const seats = Math.max(ent.memberCount, SEAT_FREE_INCLUDED);
  const seatError = checkoutSeatError(plan, seats, ent.memberCount);
  if (seatError) return { ok: false, error: seatError };

  const customerResult = await ensureStripeCustomerAction(null, formData);
  if (!customerResult.ok || !customerResult.customerId) {
    return {
      ok: false,
      error: customerResult.ok
        ? "Could not create Stripe customer."
        : customerResult.error,
    };
  }
  const checkoutCustomerId = customerResult.customerId;

  const { billingWorkspaceId: couponWorkspaceId } =
    await resolveBillingWorkspaceId(workspaceId);
  const storedCheckout = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: couponWorkspaceId },
    select: { taxUse: true },
  });
  const taxUse = parseTaxUse(
    String(formData.get("taxUse") ?? storedCheckout?.taxUse ?? ""),
  );
  return withBillingSeatSerialization(couponWorkspaceId, async (billingWorkspaceId) => {
  try {
    await requireOwner(workspaceId);
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }
  const liveEnt = await getWorkspaceEntitlements(billingWorkspaceId);
  const liveSeats = Math.max(liveEnt.memberCount, SEAT_FREE_INCLUDED);
  const liveSeatError = checkoutSeatError(plan, liveSeats, liveEnt.memberCount);
  if (liveSeatError) return { ok: false, error: liveSeatError };
  const couponBilling = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: {
      stripeCouponId: true,
      discountEndsAt: true,
      discountPercent: true,
      compAllPlans: true,
      stripeSubscriptionId: true,
      billingCountry: true,
      taxUse: true,
    },
  });
  if (coveredByPlanCode(couponBilling)) {
    return { ok: false, error: "This workspace is covered by a plan code." };
  }
  let couponId =
    couponBilling?.stripeCouponId && percentDiscountActive(couponBilling)
      ? couponBilling.stripeCouponId
      : undefined;
  if (percentDiscountActive(couponBilling) && !couponId) {
    const { stripeCouponForCheckout } = await import("@/lib/promo-codes");
    couponId = (await stripeCouponForCheckout(billingWorkspaceId)) ?? undefined;
    if (!couponId) {
      return { ok: false, error: "Could not apply the workspace discount." };
    }
  }
  const checkoutTaxUse = parseTaxUse(
    String(formData.get("taxUse") ?? couponBilling?.taxUse ?? ""),
  );
  const base = getAppBaseUrl();
  try {
    const session = await createCheckoutSubscription({
      customerId: checkoutCustomerId,
      workspaceId: billingWorkspaceId,
      plan,
      interval,
      couponId,
      seats: liveSeats,
      successUrl: `${base}/app/w/${workspaceId}?billing=success`,
      cancelUrl: `${base}/app/w/${workspaceId}?billing=cancel`,
      collectVatId: isVatCountry(couponBilling?.billingCountry ?? ""),
      taxUse: checkoutTaxUse,
    });
    if (!session.url) {
      return { ok: false, error: "Stripe did not return a checkout URL." };
    }
    return {
      ok: true,
      url: session.url,
      message: `Checkout for ${PLANS[plan].name} · ${formatUsdFromCents(totalPeriodCents(plan, liveSeats, interval))}/${interval === "YEARLY" ? "year" : "mo"} (seats beyond 5: ${formatUsdFromCents(seatPortionCents(liveSeats))}/mo equivalent).`,
    };
  } catch (err) {
    let message = err instanceof Error ? err.message : "Checkout failed.";
    console.error("[billing:checkout]", message);
    if (couponExpired(message)) {
      const replaced = await replaceExpiredCheckoutCoupon(billingWorkspaceId);
      if (replaced) {
        try {
          const session = await createCheckoutSubscription({
            customerId: checkoutCustomerId,
            workspaceId: billingWorkspaceId,
            plan,
            interval,
            couponId: replaced,
            seats: liveSeats,
            successUrl: `${base}/app/w/${workspaceId}?billing=success`,
            cancelUrl: `${base}/app/w/${workspaceId}?billing=cancel`,
            collectVatId: isVatCountry(couponBilling?.billingCountry ?? ""),
            taxUse: checkoutTaxUse,
          });
          if (session.url) {
            return {
              ok: true,
              url: session.url,
              message: `Checkout for ${PLANS[plan].name} · ${formatUsdFromCents(totalPeriodCents(plan, liveSeats, interval))}/${interval === "YEARLY" ? "year" : "mo"} (seats beyond 5: ${formatUsdFromCents(seatPortionCents(liveSeats))}/mo equivalent).`,
            };
          }
        } catch (retryErr) {
          message = retryErr instanceof Error ? retryErr.message : message;
        }
      }
    }
    return { ok: false, error: message };
  }
  }, { plan, seats, taxUse });
}

export async function getWorkspaceBillingSummaryAction(workspaceId: string) {
  const user = await requireUser();
  await requireMembership(workspaceId, user.id);
  const ent = await getWorkspaceEntitlements(workspaceId);
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
  });
  return {
    plan: ent.plan,
    planName: ent.definition.name,
    status: ent.status,
    seatQuantity: ent.seatQuantity,
    memberCount: ent.memberCount,
    interval: billing?.interval ?? null,
    periodEnd: billing?.currentPeriodEnd?.toISOString() ?? null,
    inPaymentGrace: ent.inPaymentGrace,
    billingOk: ent.billingOk,
    seatPortionLabel: formatUsdFromCents(seatPortionCents(ent.seatQuantity)),
    estimates: {
      teamMonthly: formatUsdFromCents(
        totalPeriodCents("TEAM", Math.max(ent.memberCount, 5), "MONTHLY"),
      ),
      businessMonthly: formatUsdFromCents(
        totalPeriodCents("BUSINESS", Math.max(ent.memberCount, 5), "MONTHLY"),
      ),
    },
  };
}

export async function previewBillingChangeAction(input: {
  workspaceId: string;
  plan: PlanId;
  seats: number;
  country: string;
  region: string;
  taxUse?: string;
}) {
  try {
    await requireOwner(input.workspaceId);
  } catch {
    return { ok: false as const, error: BILLING_OWNER_ERROR };
  }
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(input.workspaceId);
  const ent = await getWorkspaceEntitlements(billingWorkspaceId);
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
  });
  const seatError = checkoutQuoteError(input.plan, input.seats, ent.memberCount);
  if (seatError) return { ok: false as const, error: seatError };
  const seats =
    input.plan === "FREE"
      ? Math.max(0, Math.floor(input.seats))
      : Math.max(5, Math.floor(input.seats));
  if (coveredByPlanCode(billing)) {
    const until = billing?.discountEndsAt
      ? ` Free through ${billing.discountEndsAt.toLocaleDateString("en-US", { timeZone: "America/Denver" })}.`
      : "";
    return {
      ok: true as const,
      dueTodayCents: 0,
      billedNow: false,
      charge: "none" as const,
      nextRenewalCents: 0,
      taxDueCents: 0,
      taxNextCents: 0,
      deferredNote: `This workspace is covered by a plan code.${until}`,
    };
  }
  const quote = quoteBillingChange({
    currentPlan: ent.plan,
    currentSeats: ent.seatQuantity,
    nextPlan: input.plan,
    nextSeats: seats,
    // With no subscription this is a first checkout, whatever a lapsed code left behind.
    periodStart: billing?.stripeSubscriptionId ? billing.currentPeriodStart : null,
    periodEnd: billing?.stripeSubscriptionId ? billing.currentPeriodEnd : null,
  });
  // Moving a paid subscription to Free with extra seats goes through checkout,
  // which collects the new monthly price at once.
  const freeCheckout =
    Boolean(billing?.stripeSubscriptionId) &&
    input.plan === "FREE" &&
    billing?.plan !== "FREE" &&
    seatPortionCents(seats) > 0;
  const hasSubscription = Boolean(billing?.stripeSubscriptionId) && !freeCheckout;
  let dueTodayCents = freeCheckout ? quote.nextRenewalCents : quote.dueTodayCents;
  let nextRenewalCents = quote.nextRenewalCents;
  let deferredNote = freeCheckout ? null : quote.deferredNote;
  if (percentDiscountActive(billing)) {
    const forever = !billing?.discountEndsAt;
    const months = forever ? 0 : discountMonthsLeft(billing?.discountEndsAt ?? null);
    dueTodayCents = discountedCents(dueTodayCents, billing?.discountPercent ?? 0);
    if (forever || months > 1) {
      nextRenewalCents = discountedCents(nextRenewalCents, billing?.discountPercent ?? 0);
    }
    const discountNote = forever
      ? `${billing?.discountPercent}% off. It does not expire by months.`
      : `${billing?.discountPercent}% off for ${months} more ${months === 1 ? "month" : "months"}. After that, the plan is full price.`;
    deferredNote = [deferredNote, discountNote].filter(Boolean).join(" ");
  }
  const address = { country: input.country, region: input.region };
  const taxUse = parseTaxUse(input.taxUse);
  const [taxDue, taxNext] = await Promise.all([
    estimateTaxCents(dueTodayCents, address, taxUse),
    estimateTaxCents(nextRenewalCents, address, taxUse),
  ]);
  return {
    ok: true as const,
    dueTodayCents,
    // Only a first checkout charges at once. Changes to a live subscription
    // are prorated onto its next invoice.
    billedNow: !hasSubscription,
    charge: billingChargeTiming({
      dueCents: dueTodayCents,
      hasSubscription,
      covered: false,
      nextPlan: input.plan,
      nextSeats: seats,
    }),
    nextRenewalCents,
    taxDueCents: taxDue,
    taxNextCents: taxNext,
    deferredNote,
  };
}

/** Country and state for a device position. Used when the request has no region. */
export async function lookupDeviceRegionAction(
  latitude: number,
  longitude: number,
): Promise<{ country: string; region: string } | null> {
  await requireUser();
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  try {
    const url = new URL(
      "https://api.bigdatacloud.net/data/reverse-geocode-client",
    );
    url.searchParams.set("latitude", String(latitude));
    url.searchParams.set("longitude", String(longitude));
    url.searchParams.set("localityLanguage", "en");
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      countryCode?: string;
      principalSubdivisionCode?: string;
    };
    const country = (data.countryCode ?? "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) return null;
    const raw = (data.principalSubdivisionCode ?? "").trim().toUpperCase();
    const region = raw.includes("-") ? (raw.split("-").pop() ?? "") : raw;
    return {
      country,
      region: /^[A-Z0-9]{1,3}$/.test(region) ? region : "",
    };
  } catch (err) {
    console.error("[billing:region]", err);
    return null;
  }
}

export async function saveBillingLocationAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "").trim();
  const country = String(formData.get("country") ?? "").trim().toUpperCase();
  const region = String(formData.get("region") ?? "").trim();
  try {
    await requireOwner(workspaceId);
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }
  if (!/^[A-Z]{2}$/.test(country)) {
    return { ok: false, error: "Use a 2-letter country code, such as US." };
  }
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  await withBillingSeatSerialization(billingWorkspaceId, async () => {
    const { fenceCurrentSeatOp } = await import("@/lib/billing-sync");
    await fenceCurrentSeatOp(billingWorkspaceId);
    await prisma.workspaceBilling.update({
      where: { workspaceId: billingWorkspaceId },
      data: { billingCountry: country, billingRegion: region },
    });
  });
  revalidatePath(`/app/w/${workspaceId}/billing`);
  return { ok: true, message: "Billing location saved." };
}

export async function redeemPlanCodeAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "").trim();
  const code = String(formData.get("code") ?? "");
  let user;
  try {
    user = await requireOwner(workspaceId);
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  await getWorkspaceEntitlements(billingWorkspaceId);
  const result = await withBillingSeatSerialization(
    billingWorkspaceId,
    async () =>
      redeemAllPlansCode({
        code,
        workspaceId: billingWorkspaceId,
        userId: user.id,
        username: user.username,
      }),
    { coupon: code },
  );
  if (!result.ok) return result;
  revalidatePath(`/app/w/${workspaceId}`);
  revalidatePath(`/app/w/${workspaceId}/billing`);
  return { ok: true, message: result.message };
}

export async function applyWorkspaceBillingAction(
  _prev: BillingActionResult | null,
  formData: FormData,
): Promise<BillingActionResult> {
  const workspaceId = String(formData.get("workspaceId") ?? "").trim();
  const plan = parsePlanId(String(formData.get("plan") ?? ""));
  const seats = Math.floor(Number(formData.get("seats") ?? 0));
  const autoClose = String(formData.get("autoClose") ?? "") === "on";
  if (!workspaceId || !plan) {
    return { ok: false, error: "Pick a plan." };
  }
  const paidPlan = plan;
  try {
    await requireOwner(workspaceId);
  } catch {
    return { ok: false, error: BILLING_OWNER_ERROR };
  }
  const { billingWorkspaceId: previewBillingId } =
    await resolveBillingWorkspaceId(workspaceId);
  const ent = await getWorkspaceEntitlements(previewBillingId);
  const seatError = checkoutQuoteError(plan, seats, ent.memberCount);
  if (seatError) return { ok: false, error: seatError };
  const billedSeats =
    plan === "FREE" ? Math.max(0, seats) : Math.max(5, seats);
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  let taxUseChanged = false;
  let covered = false;
  let previousTaxUse = parseTaxUse(null);
  let previousAutoClose = false;
  let taxUse = parseTaxUse(String(formData.get("taxUse") ?? ""));
  await withBillingSeatSerialization(billingWorkspaceId, async () => {
    const fresh = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: billingWorkspaceId },
      select: {
        taxUse: true,
        compAllPlans: true,
        discountEndsAt: true,
        stripeSubscriptionId: true,
        autoCloseEmptySeats: true,
      },
    });
    if (!fresh) throw new Error("Workspace billing is missing.");
    previousTaxUse = parseTaxUse(fresh.taxUse);
    previousAutoClose = Boolean(fresh.autoCloseEmptySeats);
    if (!String(formData.get("taxUse") ?? "").trim()) {
      taxUse = previousTaxUse;
    }
    taxUseChanged = previousTaxUse !== taxUse;
    covered = coveredByPlanCode(fresh);
    const { fenceCurrentSeatOp } = await import("@/lib/billing-sync");
    await fenceCurrentSeatOp(billingWorkspaceId);
    await prisma.workspaceBilling.update({
      where: { workspaceId: billingWorkspaceId },
      data: { taxUse },
    });
  }, { plan, seats: billedSeats, taxUse });

  async function rollbackBillingDraftLocked() {
    const billingSync = await import("@/lib/billing-sync");
    await billingSync.fenceCurrentSeatOp(billingWorkspaceId);
    const fence = billingSync.currentSeatOp()?.fence;
    if (fence == null) throw new Error("Seat change is missing its billing lock.");
    await prisma.workspaceBilling.updateMany({
      where: {
        workspaceId: billingWorkspaceId,
        seatSyncFence: fence,
        taxUse,
      },
      data: {
        taxUse: previousTaxUse,
        autoCloseEmptySeats: previousAutoClose,
      },
    });
  }

  async function rollbackBillingDraft() {
    await withBillingSeatSerialization(billingWorkspaceId, async () => {
      await rollbackBillingDraftLocked();
    }, { plan, seats: billedSeats, taxUse: previousTaxUse });
  }

  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
  });
  const combineDone = String(formData.get("combineDone") ?? "") === "1";
  if (
    !combineDone &&
    billing?.plan === "ENTERPRISE" &&
    (plan === "TEAM" || plan === "BUSINESS")
  ) {
    const siblings = await siblingWorkspaces(workspaceId);
    if (siblings.length > 1) {
      await rollbackBillingDraft();
      return {
        ok: true,
        url: `/app/w/${workspaceId}/enterprise/combine?plan=${plan}&seats=${billedSeats}`,
        message: "Combine the Enterprise workspaces before this plan change.",
      };
    }
  }
  if (covered) {
    let stillCovered = false;
    try {
    stillCovered = await withBillingSeatSerialization(
      billingWorkspaceId,
      async () => {
        const fresh = await prisma.workspaceBilling.findUnique({
          where: { workspaceId: billingWorkspaceId },
          select: { compAllPlans: true, discountEndsAt: true, stripeSubscriptionId: true },
        });
        if (!coveredByPlanCode(fresh)) return false;
        const { fenceCurrentSeatOp } = await import("@/lib/billing-sync");
        await fenceCurrentSeatOp(billingWorkspaceId);
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${billingWorkspaceId} FOR UPDATE`;
          await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
          const locked = await tx.workspaceBilling.findUnique({
            where: { workspaceId: billingWorkspaceId },
            select: { compAllPlans: true, discountEndsAt: true, stripeSubscriptionId: true },
          });
          if (!coveredByPlanCode(locked)) {
            throw new Error("COMP_CHANGED");
          }
          await tx.workspaceBilling.update({
            where: { workspaceId: billingWorkspaceId },
            data: {
              plan,
              status: "ACTIVE",
              interval: "MONTHLY",
              seatQuantity: billedSeats,
              pendingPlan: null,
              pendingSeatQuantity: null,
              pendingEffectiveAt: null,
              paymentGraceUntil: null,
              autoCloseEmptySeats: plan === "ENTERPRISE" ? autoClose : false,
            },
          });
        });
        await setSeatsAbovePurchased(billingWorkspaceId, 0);
        return true;
      },
      { plan, seats: billedSeats, taxUse },
    );
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "COMP_CHANGED") {
        throw error;
      }
      stillCovered = false;
    }
    if (!stillCovered) {
      await rollbackBillingDraft();
      return {
        ok: false,
        error: "This workspace is no longer covered by a plan code. Reload and try again.",
      };
    }
    revalidatePath(`/app/w/${workspaceId}`);
    revalidatePath(`/app/w/${workspaceId}/billing`);
    return {
      ok: true,
      message: `${PLANS[plan].name} is on. This workspace stays free.`,
    };
  }

  if (
    plan === "FREE" &&
    billedSeats <= SEAT_FREE_INCLUDED &&
    !billing?.stripeSubscriptionId
  ) {
    revalidatePath(`/app/w/${workspaceId}`);
    revalidatePath(`/app/w/${workspaceId}/billing`);
    await rollbackBillingDraft();
    return {
      ok: true,
      message: "Free includes 5 people. Seats 6–10 are $2.50 each.",
    };
  }

  if (!isStripeConfigured()) {
    await rollbackBillingDraft();
    return { ok: false, error: "Stripe is not configured." };
  }

  return withBillingSeatSerialization(
    billingWorkspaceId,
    async () => {
      const { fenceCurrentSeatOp } = await import("@/lib/billing-sync");
      await fenceCurrentSeatOp(billingWorkspaceId);
      try {
        await requireOwner(workspaceId);
      } catch {
        await rollbackBillingDraftLocked();
        return { ok: false, error: BILLING_OWNER_ERROR };
      }
      const liveEnt = await getWorkspaceEntitlements(billingWorkspaceId);
      const liveSeatError = checkoutQuoteError(plan, billedSeats, liveEnt.memberCount);
      if (liveSeatError) {
        await rollbackBillingDraftLocked();
        return { ok: false, error: liveSeatError };
      }
      const liveCover = await prisma.workspaceBilling.findUnique({
        where: { workspaceId: billingWorkspaceId },
        select: {
          compAllPlans: true,
          discountEndsAt: true,
          stripeSubscriptionId: true,
          taxUse: true,
        },
      });
      if (coveredByPlanCode(liveCover) !== covered) {
        await rollbackBillingDraftLocked();
        return {
          ok: false,
          error: "This workspace is no longer covered by a plan code. Reload and try again.",
        };
      }
      if (!String(formData.get("taxUse") ?? "").trim()) {
        taxUse = parseTaxUse(liveCover?.taxUse ?? previousTaxUse);
      }
      const liveBilling = await prisma.workspaceBilling.findUnique({
        where: { workspaceId: billingWorkspaceId },
      });
      await prisma.workspaceBilling.update({
        where: { workspaceId: billingWorkspaceId },
        data: { autoCloseEmptySeats: plan === "ENTERPRISE" ? autoClose : false },
      });

      let applied: Awaited<ReturnType<typeof applySubscriptionChange>>;
      try {
        applied = await applySubscriptionChange({
          workspaceId: billingWorkspaceId,
          nextPlan: plan,
          nextSeats: billedSeats,
          taxUseChanged,
        });
      } catch (err) {
        const message = stripeErrorMessage(err);
        console.error("[billing:change]", message);
        if (
          missingStripeResource(message, "subscription") ||
          missingStripeResource(message, "customer")
        ) {
          await prisma.workspaceBilling.update({
            where: { workspaceId: billingWorkspaceId },
            data: {
              stripeSubscriptionId: null,
              stripeBaseItemId: null,
              stripeSeatItemId: null,
            },
          });
          applied = { mode: "checkout" };
        } else {
          await rollbackBillingDraftLocked();
          return { ok: false, error: message };
        }
      }
      if (applied.mode === "updated") {
        const changed = await prisma.workspaceBilling.findUnique({
          where: { workspaceId: billingWorkspaceId },
          select: { seatQuantity: true },
        });
        // A new quantity chosen by the owner is all purchased capacity. A
        // later-dated reduction is settled when it takes effect.
        if (changed?.seatQuantity !== liveBilling?.seatQuantity) {
          await setSeatsAbovePurchased(billingWorkspaceId, 0);
        }
        revalidatePath(`/app/w/${workspaceId}`);
        revalidatePath(`/app/w/${workspaceId}/billing`);
        return {
          ok: true,
          message: taxUseChanged
            ? "Billing updated. The next invoice uses this choice."
            : "Billing updated on the current subscription.",
        };
      }

      const owner = await requireOwner(workspaceId).catch(() => null);
      let customerResult = await ensureStripeCustomerAction(null, formData);
      if (
        !customerResult.ok &&
        owner &&
        missingStripeResource(customerResult.error, "customer")
      ) {
        await prisma.user.update({
          where: { id: owner.id },
          data: { stripeCustomerId: null },
        });
        customerResult = await ensureStripeCustomerAction(null, formData);
      }
      if (!customerResult.ok || !customerResult.customerId) {
        await rollbackBillingDraftLocked();
        return {
          ok: false,
          error: customerResult.ok
            ? "Could not create Stripe customer."
            : customerResult.error,
        };
      }
      let customerId = customerResult.customerId;
      const base = getAppBaseUrl();
      const fullDiscount =
        (liveBilling?.discountPercent ?? billing?.discountPercent ?? 0) >= 100 &&
        percentDiscountActive(liveBilling ?? billing);
      let couponId = await stripeCouponForCheckout(billingWorkspaceId);
      if (percentDiscountActive(liveBilling ?? billing) && !couponId) {
        await rollbackBillingDraftLocked();
        return { ok: false, error: "Could not apply the workspace discount." };
      }
      const successUrl = `${base}/app/w/${workspaceId}/billing?billing=success`;
      const cancelUrl = `${base}/app/w/${workspaceId}/billing?billing=cancel`;

      async function openCheckout(
        skipTax: boolean,
        coupon: string | null,
        forCustomer: string,
      ) {
        const liveCheckout = await getWorkspaceEntitlements(billingWorkspaceId);
        const liveCheckoutSeats = Math.max(billedSeats, liveCheckout.memberCount);
        return createCheckoutSubscription({
          customerId: forCustomer,
          workspaceId: billingWorkspaceId,
          plan: paidPlan,
          interval: "MONTHLY",
          seats: liveCheckoutSeats,
          successUrl,
          cancelUrl,
          skipTax,
          couponId: coupon,
          collectVatId: isVatCountry(
            normalizeCountry(
              String(formData.get("country") ?? billing?.billingCountry ?? ""),
            ),
          ),
          taxUse,
        });
      }

      try {
        const session = await openCheckout(fullDiscount, couponId, customerId);
        if (!session.url) {
          await rollbackBillingDraftLocked();
          return { ok: false, error: "Stripe did not return a payment page." };
        }
        return { ok: true, url: session.url };
      } catch (err) {
        let message = stripeErrorMessage(err);
        console.error("[billing:checkout]", message);
        if (owner && missingStripeResource(message, "customer")) {
          await prisma.user.update({
            where: { id: owner.id },
            data: { stripeCustomerId: null },
          });
          const replaced = await ensureStripeCustomerAction(null, formData);
          if (replaced.ok && replaced.customerId) customerId = replaced.customerId;
        }
        if (missingStripeResource(message, "coupon")) {
          const { fenceCurrentSeatOp } = await import("@/lib/billing-sync");
          await fenceCurrentSeatOp(billingWorkspaceId);
          await prisma.workspaceBilling.update({
            where: { workspaceId: billingWorkspaceId },
            data: { stripeCouponId: null },
          });
          couponId = await stripeCouponForCheckout(billingWorkspaceId);
          if (percentDiscountActive(liveBilling ?? billing) && !couponId) {
            await rollbackBillingDraftLocked();
            return { ok: false, error: "Could not apply the workspace discount." };
          }
        }
        if (couponExpired(message)) {
          couponId = await replaceExpiredCheckoutCoupon(billingWorkspaceId);
          if (percentDiscountActive(liveBilling ?? billing) && !couponId) {
            await rollbackBillingDraftLocked();
            return { ok: false, error: "Could not apply the workspace discount." };
          }
        }
        if (
          fullDiscount ||
          message.toLowerCase().includes("tax") ||
          missingStripeResource(message, "customer") ||
          missingStripeResource(message, "coupon") ||
          couponExpired(message)
        ) {
          try {
            const session = await openCheckout(true, couponId, customerId);
            if (session.url) return { ok: true, url: session.url };
          } catch (retryErr) {
            message = stripeErrorMessage(retryErr);
            console.error("[billing:checkout-retry]", message);
          }
        }
        await rollbackBillingDraftLocked();
        return { ok: false, error: message };
      }
    },
    {
      plan,
      seats: billedSeats,
      taxUse,
      coupon: billing?.stripeCouponId ?? null,
    },
  );
}

function stripeErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Could not open the payment page.";
}

function missingStripeResource(message: string, noun: string): boolean {
  return message.toLowerCase().includes(`no such ${noun}`);
}

function couponExpired(message: string) {
  const text = message.toLowerCase();
  return text.includes("coupon") && text.includes("expired");
}

export async function revalidateBillingPaths(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
  revalidatePath("/app");
}
