import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import {
  currentSeatOp,
  fenceCurrentSeatOp,
  seatIdempotency,
  syncSubscriptionToWorkspace,
  withBillingSeatSerialization,
} from "@/lib/billing-sync";
import { compActive, compEnded } from "@/lib/billing-quote";
import { resolveBillingWorkspaceId } from "@/lib/entitlements";
import {
  addMonths,
  firstCodeLimit,
  generatePromoCode,
  normalizePromoCode,
  percentDiscountActive,
  PROMO_CODE_MAX,
  PROMO_KIND_ALL_PLANS,
  PROMO_KIND_DISCOUNT,
  stripeCouponLimitFields,
} from "@/lib/promo-code";

export async function createAllPlansCode(createdById: string, note?: string) {
  const code = generatePromoCode();
  await prisma.promoCode.create({
    data: {
      code,
      kind: PROMO_KIND_ALL_PLANS,
      discountPercent: 100,
      durationMonths: 120,
      maxRedemptions: 1,
      createdById,
      note: note?.trim() || null,
    },
  });
  return { code };
}

export async function createDiscountCode(input: {
  createdById: string;
  code?: string;
  discountPercent: number;
  maxRedemptions: number;
  maxPerUser: number;
  durationMonths: number;
  expiresAt: Date | null;
  note?: string;
}) {
  const typed = normalizePromoCode(input.code ?? "");
  const custom = typed || generatePromoCode();
  if (typed) {
    if (/[\u0000-\u001F\u007F]/.test(typed)) {
      return { ok: false as const, error: "Codes can’t include line breaks." };
    }
    if ([...typed].length > PROMO_CODE_MAX) {
      return { ok: false as const, error: "Codes can be up to 24 characters." };
    }
  }
  const percent = Math.round(input.discountPercent);
  const uses = Math.round(input.maxRedemptions);
  const perUser = Math.round(input.maxPerUser);
  const months = Math.round(input.durationMonths);
  if (!Number.isSafeInteger(percent) || percent < 1 || percent > 100) {
    return { ok: false as const, error: "Discount must be from 1% to 100%." };
  }
  if (!Number.isSafeInteger(uses) || uses < 0) {
    return { ok: false as const, error: "Max uses needs a whole number. Use 0 for unlimited." };
  }
  if (!Number.isSafeInteger(perUser) || perUser < 0) {
    return { ok: false as const, error: "Uses per person needs a whole number. Use 0 for unlimited." };
  }
  if (!Number.isSafeInteger(months) || months < 0 || months > 60) {
    return { ok: false as const, error: "Monthly duration can be 0–60 months." };
  }
  if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
    return { ok: false as const, error: "The last day to redeem must be in the future." };
  }
  const taken = await prisma.promoCode.findFirst({
    where: { code: { equals: custom, mode: "insensitive" } },
    select: { id: true },
  });
  if (taken) return { ok: false as const, error: "That code already exists." };
  try {
    await prisma.promoCode.create({
      data: {
        code: custom,
        kind: PROMO_KIND_DISCOUNT,
        discountPercent: percent,
        durationMonths: months,
        maxRedemptions: uses,
        maxPerUser: perUser,
        expiresAt: input.expiresAt,
        createdById: input.createdById,
        note: input.note?.trim() || null,
      },
    });
  } catch {
    return { ok: false as const, error: "That code already exists." };
  }
  return { ok: true as const, code: custom };
}

export async function deactivatePromoCode(id: string) {
  await prisma.promoCode.update({
    where: { id },
    data: { active: false, deactivatedAt: new Date() },
  });
}

export async function redeemAllPlansCode(opts: {
  code: string;
  workspaceId: string;
  userId: string;
  username: string;
}) {
  const code = normalizePromoCode(opts.code);
  if (!code) {
    return { ok: false as const, error: "Enter a code." };
  }
  const promo = await prisma.promoCode.findFirst({
    where: { code: { equals: code, mode: "insensitive" } },
    orderBy: [{ active: "desc" }, { createdAt: "desc" }],
  });
  if (!promo || !promo.active) {
    return { ok: false as const, error: "That code can't be used." };
  }
  if (promo.expiresAt && promo.expiresAt.getTime() <= Date.now()) {
    return { ok: false as const, error: "That code is no longer available." };
  }
  if (promo.kind === PROMO_KIND_DISCOUNT) {
    return redeemDiscountCode(promo, opts);
  }
  if (promo.kind !== PROMO_KIND_ALL_PLANS) {
    return { ok: false as const, error: "That code can't be used." };
  }
  return redeemLegacyFreeCode(promo.id, opts);
}

async function claimRedemption(
  tx: Prisma.TransactionClient,
  input: {
    promoId: string;
    workspaceId: string;
    userId: string;
    username: string;
  },
) {
  await tx.$queryRaw`SELECT "id" FROM "PromoCode" WHERE "id" = ${input.promoId} FOR UPDATE`;
  const promo = await tx.promoCode.findUnique({ where: { id: input.promoId } });
  if (!promo) return { ok: false as const, error: "That code can't be used." };
  const existing = await tx.promoRedemption.findUnique({
    where: {
      promoCodeId_workspaceId: {
        promoCodeId: input.promoId,
        workspaceId: input.workspaceId,
      },
    },
  });
  const usedByAccount =
    promo.maxPerUser > 0
      ? await tx.promoRedemption.count({
          where: { promoCodeId: input.promoId, userId: input.userId },
        })
      : 0;
  const blocked = firstCodeLimit({
    active: promo.active,
    expiresAt: promo.expiresAt,
    workspaceAlreadyUsed: Boolean(existing),
    maxPerUser: promo.maxPerUser,
    usedByAccount,
    maxRedemptions: promo.maxRedemptions,
    redemptionCount: promo.redemptionCount,
  });
  if (blocked) return { ok: false as const, error: blocked };
  const claimed = await tx.promoCode.updateMany({
    where: {
      id: input.promoId,
      active: true,
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        ...(promo.maxRedemptions > 0
          ? [{ redemptionCount: { lt: promo.maxRedemptions } }]
          : []),
      ],
    },
    data: {
      redemptionCount: { increment: 1 },
      redeemedAt: new Date(),
      redeemedWorkspaceId: input.workspaceId,
    },
  });
  if (claimed.count !== 1) {
    const latest = await tx.promoCode.findUnique({ where: { id: input.promoId } });
    return {
      ok: false as const,
      error:
        (latest &&
          firstCodeLimit({
            active: latest.active,
            expiresAt: latest.expiresAt,
            workspaceAlreadyUsed: Boolean(existing),
            maxPerUser: latest.maxPerUser,
            usedByAccount,
            maxRedemptions: latest.maxRedemptions,
            redemptionCount: latest.redemptionCount,
          })) ||
        "That code can't be used.",
    };
  }
  const workspace = await tx.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { name: true },
  });
  await tx.promoRedemption.create({
    data: {
      promoCodeId: input.promoId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      redeemedUsername: input.username,
      workspaceName: workspace?.name ?? "",
      discountPercent: promo.discountPercent,
      durationMonths: promo.durationMonths,
    },
  });
  return { ok: true as const };
}

async function redeemLegacyFreeCode(
  promoId: string,
  opts: { workspaceId: string; userId: string; username: string },
) {
  const { billingWorkspaceId: workspaceId } = await resolveBillingWorkspaceId(
    opts.workspaceId,
  );
  const result = await prisma.$transaction(async (tx) => {
    const promo = await tx.promoCode.findUnique({ where: { id: promoId } });
    if (!promo) return { ok: false as const, error: "That code can't be used." };
    const billing = await tx.workspaceBilling.findUnique({ where: { workspaceId } });
    if (compActive(billing)) {
      return {
        ok: false as const,
        error: "This workspace already has free access to every plan.",
      };
    }
    const claimed = await claimRedemption(tx, {
      promoId: promo.id,
      workspaceId,
      userId: opts.userId,
      username: opts.username,
    });
    if (!claimed.ok) return claimed;
    const members = await tx.membership.count({ where: { workspaceId } });
    const seats = Math.max(billing?.seatQuantity ?? 5, members, 100);
    await tx.workspaceBilling.upsert({
      where: { workspaceId },
      create: {
        workspaceId,
        plan: "ENTERPRISE",
        status: "ACTIVE",
        interval: "MONTHLY",
        seatQuantity: seats,
        compAllPlans: true,
        discountPercent: 100,
      },
      update: {
        plan: "ENTERPRISE",
        status: "ACTIVE",
        interval: "MONTHLY",
        seatQuantity: seats,
        compAllPlans: true,
        discountPercent: 100,
        // An ended code's date must not end this one.
        discountEndsAt: null,
        pendingPlan: null,
        pendingSeatQuantity: null,
        pendingEffectiveAt: null,
        paymentGraceUntil: null,
        cancelAtPeriodEnd: false,
      },
    });
    await tx.seatBump.updateMany({
      where: { workspaceId, compensatedAt: null },
      data: { compensatedAt: new Date() },
    });
    return {
      ok: true as const,
      seats,
      stripeSubscriptionId: billing?.stripeSubscriptionId ?? null,
      legacy: true as const,
    };
  });
  if (!result.ok) return result;
  const cancelNote = await cancelStripeSubscription(
    result.stripeSubscriptionId,
    workspaceId,
  );
  return {
    ok: true as const,
    message: `Every plan is free on this workspace. It is on Enterprise with ${result.seats} seats.${cancelNote}`,
  };
}

async function redeemDiscountCode(
  promo: {
    id: string;
    discountPercent: number;
    durationMonths: number;
    maxRedemptions: number;
    maxPerUser: number;
  },
  opts: { workspaceId: string; userId: string; username: string },
) {
  const { workspaceId } = opts;
  const endsAt =
    promo.durationMonths > 0 ? addMonths(new Date(), promo.durationMonths) : null;
  const result = await prisma.$transaction(async (tx) => {
    const billing = await tx.workspaceBilling.findUnique({ where: { workspaceId } });
    const discountStillOn = Boolean(
      compActive(billing) || percentDiscountActive(billing),
    );
    if (discountStillOn) {
      const samePromo = await tx.promoRedemption.findFirst({
        where: { workspaceId, promoCodeId: promo.id },
        select: { id: true },
      });
      if (samePromo && !billing?.stripeCouponId) {
        return {
          ok: true as const,
          stripeSubscriptionId: billing?.stripeSubscriptionId ?? null,
        };
      }
      return {
        ok: false as const,
        error: "This workspace already has a discount.",
      };
    }
    const claimed = await claimRedemption(tx, {
      promoId: promo.id,
      workspaceId,
      userId: opts.userId,
      username: opts.username,
    });
    if (!claimed.ok) return claimed;
    await tx.workspaceBilling.upsert({
      where: { workspaceId },
      create: {
        workspaceId,
        plan: "FREE",
        status: "ACTIVE",
        seatQuantity: 5,
        compAllPlans: false,
        discountPercent: promo.discountPercent,
        discountEndsAt: endsAt,
      },
      update: {
        compAllPlans: false,
        discountPercent: promo.discountPercent,
        discountEndsAt: endsAt,
      },
    });
    return {
      ok: true as const,
      stripeSubscriptionId: billing?.stripeSubscriptionId ?? null,
    };
  });
  if (!result.ok) return result;

  let extra = "";
  const couponId = await ensureStripeCoupon(promo.id);
  if (!couponId) {
    return {
      ok: false as const,
      error: "Could not save the Stripe coupon. Try the code again.",
    };
  } else {
    await prisma.workspaceBilling.update({
      where: { workspaceId },
      data: { stripeCouponId: couponId },
    });
    if (result.stripeSubscriptionId) {
      const applied = await applyCouponToSubscription(
        result.stripeSubscriptionId,
        couponId,
      );
      if (!applied) {
        return {
          ok: false as const,
          error: "Could not apply the discount to the current subscription.",
        };
      }
    }
  }

  const months = promo.durationMonths === 1 ? "1 month" : `${promo.durationMonths} months`;
  const lead =
    promo.durationMonths <= 0
      ? result.stripeSubscriptionId
        ? `${promo.discountPercent}% off is on this workspace. It does not expire by months.`
        : `${promo.discountPercent}% off. It does not expire by months. Choose a plan below and enter a card.`
      : result.stripeSubscriptionId
        ? `${promo.discountPercent}% off for ${months} is on this workspace.`
        : `${promo.discountPercent}% off for ${months}. Choose a plan below and enter a card. Nothing is charged until the discount ends.`;
  return { ok: true as const, message: `${lead}${extra}` };
}

/** Coupon for checkout. A timed discount always needs one so Stripe records the subscription. */
export async function stripeCouponForCheckout(workspaceId: string) {
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: {
      stripeCouponId: true,
      discountEndsAt: true,
      discountPercent: true,
      compAllPlans: true,
    },
  });
  if (!billing || !percentDiscountActive(billing)) {
    return null;
  }
  if (billing.stripeCouponId) return billing.stripeCouponId;
  const redemption = await prisma.promoRedemption.findFirst({
    where: { workspaceId },
    orderBy: { redeemedAt: "desc" },
    select: { promoCodeId: true },
  });
  if (!redemption) return null;
  const couponId = await ensureStripeCoupon(redemption.promoCodeId);
  if (!couponId) return null;
  await prisma.workspaceBilling.update({
    where: { workspaceId },
    data: { stripeCouponId: couponId },
  });
  return couponId;
}

/**
 * An older coupon can still carry the last redeem day. A workspace that
 * already redeemed keeps its discount, so checkout gets a fresh coupon
 * without that cutoff.
 */
export async function replaceExpiredCheckoutCoupon(workspaceId: string) {
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  workspaceId = billingWorkspaceId;
  return withBillingSeatSerialization(workspaceId, async () => {
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
    select: {
      discountEndsAt: true,
      discountPercent: true,
      compAllPlans: true,
    },
  });
  if (!billing || !percentDiscountActive(billing)) return null;
  const redemption = await prisma.promoRedemption.findFirst({
    where: { workspaceId },
    orderBy: { redeemedAt: "desc" },
    select: { promoCodeId: true },
  });
  if (!redemption) return null;
  const promo = await prisma.promoCode.findUnique({
    where: { id: redemption.promoCodeId },
  });
  if (!promo) return null;
  const stripe = getStripe();
  if (!stripe) return null;
  try {
    await fenceCurrentSeatOp(workspaceId);
    const coupon = await stripe.coupons.create(
      {
        percent_off: promo.discountPercent,
        name: `${promo.discountPercent}% ${promo.code}`.slice(0, 40),
        duration: promo.durationMonths > 0 ? "repeating" : "forever",
        ...(promo.durationMonths > 0
          ? { duration_in_months: promo.durationMonths }
          : {}),
        metadata: {
          promoCodeId: promo.id,
          code: promo.code,
          workspaceId,
        },
      },
      {
        idempotencyKey: seatIdempotency(
          `coupon-replace:${workspaceId}:${promo.id}:${promo.discountPercent}:${promo.durationMonths}:${promo.maxRedemptions}:${promo.maxPerUser}`,
        ),
      },
    );
    await prisma.workspaceBilling.update({
      where: { workspaceId },
      data: { stripeCouponId: coupon.id },
    });
    return coupon.id;
  } catch (err) {
    console.error("[billing:coupon-replace]", err);
    return null;
  }
  }, { coupon: "replace-expired" });
}

async function ensureStripeCoupon(promoId: string) {
  const promo = await prisma.promoCode.findUnique({ where: { id: promoId } });
  if (!promo) return null;
  if (promo.stripeCouponId) return promo.stripeCouponId;
  const stripe = getStripe();
  if (!stripe) return null;
  try {
    const store = currentSeatOp();
    if (!store) throw new Error("Seat change is missing its billing lock.");
    await fenceCurrentSeatOp(store.billingWorkspaceId);
    const coupon = await stripe.coupons.create(
      {
        percent_off: promo.discountPercent,
        name: `${promo.discountPercent}% ${promo.code}`.slice(0, 40),
        ...stripeCouponLimitFields(promo),
        metadata: { promoCodeId: promo.id, code: promo.code },
      },
      {
        idempotencyKey: seatIdempotency(
          `coupon:${promo.id}:${promo.discountPercent}:${promo.durationMonths}:${promo.maxRedemptions}:${promo.maxPerUser}`,
        ),
      },
    );
    await prisma.promoCode.update({
      where: { id: promo.id },
      data: { stripeCouponId: coupon.id },
    });
    return coupon.id;
  } catch (err) {
    console.error("[billing:coupon]", err);
    return null;
  }
}

async function applyCouponToSubscription(subscriptionId: string, couponId: string) {
  const stripe = getStripe();
  if (!stripe) return false;
  try {
    const store = currentSeatOp();
    if (!store) throw new Error("Seat change is missing its billing lock.");
    await fenceCurrentSeatOp(store.billingWorkspaceId);
    await stripe.subscriptions.update(
      subscriptionId,
      { discounts: [{ coupon: couponId }] },
      {
        idempotencyKey: seatIdempotency(
          `coupon-apply:${subscriptionId}:${couponId}`,
        ),
      },
    );
    return true;
  } catch (err) {
    console.error("[billing:coupon-apply]", err);
    return false;
  }
}

async function cancelStripeSubscription(
  subscriptionId: string | null,
  workspaceId: string,
) {
  if (!subscriptionId) return "";
  const stripe = getStripe();
  if (!stripe) return "";
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  workspaceId = billingWorkspaceId;
  try {
    await fenceCurrentSeatOp(workspaceId);
    await stripe.subscriptions.cancel(subscriptionId, undefined, {
      idempotencyKey: seatIdempotency(`comp-cancel:${subscriptionId}`),
    });
    await prisma.workspaceBilling.update({
      where: { workspaceId },
      data: {
        stripeSubscriptionId: null,
        stripeBaseItemId: null,
        stripeSeatItemId: null,
      },
    });
    return "";
  } catch (err) {
    console.error("[billing:comp-cancel]", err);
    return " The previous card subscription is still in Stripe. Cancel it there so the card is not charged again.";
  }
}

/** A subscription Stripe is billing that the webhook has not recorded yet. */
async function liveSubscriptionFor(workspaceId: string) {
  const stripe = getStripe();
  if (!stripe) return null;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { owner: { select: { stripeCustomerId: true } } },
  });
  const customer = workspace?.owner.stripeCustomerId;
  if (!customer) return null;
  const { data } = await stripe.subscriptions.list({
    customer,
    status: "all",
    limit: 100,
  });
  const dead = ["canceled", "incomplete", "incomplete_expired"];
  return (
    data.find(
      (sub) =>
        !dead.includes(sub.status) &&
        sub.metadata?.workspaceId === workspaceId,
    ) ?? null
  );
}

/** A checkout page open this long after the code ended no longer holds it up. */
const OPEN_CHECKOUT_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * False while a checkout page opened for this workspace could still be paid.
 * New pages are only opened under the billing claim the caller holds, so once
 * this is true none can turn into a subscription behind the caller's back.
 */
async function noCheckoutPending(workspaceId: string, endedAt: Date, now: Date) {
  const stripe = getStripe();
  if (!stripe) return true;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { owner: { select: { stripeCustomerId: true } } },
  });
  const customer = workspace?.owner.stripeCustomerId;
  if (!customer) return true;
  const { data } = await stripe.checkout.sessions.list({
    customer,
    status: "open",
    limit: 100,
  });
  const open = data.filter((session) => session.metadata?.workspaceId === workspaceId);
  if (!open.length) return true;
  if (now.getTime() - endedAt.getTime() < OPEN_CHECKOUT_GRACE_MS) return false;
  // Refused by Stripe if it was paid meanwhile, which leaves it for next run.
  for (const session of open) await stripe.checkout.sessions.expire(session.id);
  return true;
}

/** The recorded subscription, or null when Stripe says it is over or gone. */
async function recordedSubscription(id: string) {
  const stripe = getStripe();
  if (!stripe) throw new Error("Stripe is not configured, so nothing can be checked.");
  try {
    const subscription = await stripe.subscriptions.retrieve(id);
    const over = ["canceled", "incomplete_expired"];
    return over.includes(subscription.status) ? null : subscription;
  } catch (error) {
    if ((error as { code?: string }).code === "resource_missing") return null;
    throw error;
  }
}

/**
 * End free periods whose months have run out. What Stripe holds wins: a live
 * subscription is synced, and only a workspace with none drops to Free. Each
 * decision is made whole under the billing claim.
 */
export async function expireEndedDiscounts() {
  const now = new Date();
  const due = await prisma.workspaceBilling.findMany({
    where: { compAllPlans: true, discountEndsAt: { lte: now } },
    select: { id: true, workspaceId: true },
  });
  let processed = 0;
  for (const { id, workspaceId } of due) {
    try {
      const ended = await withBillingSeatSerialization(workspaceId, async (billingWorkspaceId) => {
        await fenceCurrentSeatOp(billingWorkspaceId);
        const fresh = await prisma.workspaceBilling.findUnique({ where: { id } });
        if (!fresh || !compEnded(fresh, now)) return false;
        if (!(await noCheckoutPending(fresh.workspaceId, fresh.discountEndsAt!, now))) {
          return false;
        }

        let subscription = fresh.stripeSubscriptionId
          ? await recordedSubscription(fresh.stripeSubscriptionId)
          : null;
        if (!subscription) {
          const live = await liveSubscriptionFor(fresh.workspaceId);
          // A listed subscription need not carry its items; read it whole.
          if (live) subscription = await getStripe()!.subscriptions.retrieve(live.id);
        }
        if (subscription) {
          await syncSubscriptionToWorkspace(subscription);
          const synced = await prisma.workspaceBilling.findUniqueOrThrow({ where: { id } });
          if (compEnded(synced, now)) {
            throw new Error(`Subscription ${subscription.id} could not be synced.`);
          }
          return true;
        }

        await fenceCurrentSeatOp(billingWorkspaceId);
        await prisma.workspaceBilling.update({
          where: { id },
          data: {
            compAllPlans: false,
            discountPercent: null,
            discountEndsAt: null,
            stripeCouponId: null,
            plan: "FREE",
            status: "ACTIVE",
            seatQuantity: 5,
            interval: null,
            stripeSubscriptionId: null,
            stripeBaseItemId: null,
            stripeSeatItemId: null,
            pendingPlan: null,
            pendingSeatQuantity: null,
            pendingEffectiveAt: null,
          },
        });
        await prisma.seatBump.updateMany({
          where: { workspaceId: fresh.workspaceId, compensatedAt: null },
          data: { compensatedAt: new Date() },
        });
        return true;
      });
      if (ended) processed += 1;
    } catch (error) {
      // Left as it is: the next run asks again.
      console.error("[billing:expire-code]", workspaceId, error);
    }
  }
  return processed;
}
