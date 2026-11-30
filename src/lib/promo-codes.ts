import "server-only";
import { prisma } from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import {
  generatePromoCode,
  normalizePromoCode,
  PROMO_KIND_ALL_PLANS,
} from "@/lib/promo-code";

export async function createAllPlansCode(createdById: string, note?: string) {
  const code = generatePromoCode();
  await prisma.promoCode.create({
    data: {
      code,
      kind: PROMO_KIND_ALL_PLANS,
      maxRedemptions: 1,
      createdById,
      note: note?.trim() || null,
    },
  });
  return { code };
}

export async function redeemAllPlansCode(opts: {
  code: string;
  workspaceId: string;
}) {
  const code = normalizePromoCode(opts.code);
  if (code.length < 8) {
    return { ok: false as const, error: "Enter a code." };
  }

  const result = await prisma.$transaction(async (tx) => {
    const promo = await tx.promoCode.findUnique({ where: { code } });
    if (!promo || promo.kind !== PROMO_KIND_ALL_PLANS) {
      return { ok: false as const, error: "That code can't be used." };
    }
    const billing = await tx.workspaceBilling.findUnique({
      where: { workspaceId: opts.workspaceId },
    });
    if (billing?.compAllPlans) {
      return {
        ok: false as const,
        error: "This workspace already has free access to every plan.",
      };
    }
    const claimed = await tx.promoCode.updateMany({
      where: {
        id: promo.id,
        redemptionCount: { lt: promo.maxRedemptions },
      },
      data: {
        redemptionCount: { increment: 1 },
        redeemedAt: new Date(),
        redeemedWorkspaceId: opts.workspaceId,
      },
    });
    if (claimed.count !== 1) {
      return { ok: false as const, error: "That code has already been used." };
    }
    const members = await tx.membership.count({
      where: { workspaceId: opts.workspaceId },
    });
    const seats = Math.max(billing?.seatQuantity ?? 5, members, 100);
    await tx.workspaceBilling.upsert({
      where: { workspaceId: opts.workspaceId },
      create: {
        workspaceId: opts.workspaceId,
        plan: "ENTERPRISE",
        status: "ACTIVE",
        interval: "MONTHLY",
        seatQuantity: seats,
        compAllPlans: true,
      },
      update: {
        plan: "ENTERPRISE",
        status: "ACTIVE",
        interval: "MONTHLY",
        seatQuantity: seats,
        compAllPlans: true,
        pendingPlan: null,
        pendingSeatQuantity: null,
        pendingEffectiveAt: null,
        paymentGraceUntil: null,
        cancelAtPeriodEnd: false,
      },
    });
    return {
      ok: true as const,
      seats,
      stripeSubscriptionId: billing?.stripeSubscriptionId ?? null,
    };
  });

  if (!result.ok) return result;

  let cancelNote = "";
  if (result.stripeSubscriptionId) {
    const stripe = getStripe();
    if (stripe) {
      try {
        await stripe.subscriptions.cancel(result.stripeSubscriptionId);
        await prisma.workspaceBilling.update({
          where: { workspaceId: opts.workspaceId },
          data: {
            stripeSubscriptionId: null,
            stripeBaseItemId: null,
            stripeSeatItemId: null,
          },
        });
      } catch (err) {
        console.error("[billing:comp-cancel]", err);
        cancelNote =
          " The previous card subscription is still in Stripe. Cancel it there so the card is not charged again.";
      }
    }
  }

  return {
    ok: true as const,
    message: `Every plan is free on this workspace. It is on Enterprise with ${result.seats} seats.${cancelNote}`,
  };
}
