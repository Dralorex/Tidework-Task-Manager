import {
  baseFeeCents,
  PLANS,
  seatPortionCents,
  totalPeriodCents,
  type PlanId,
} from "@/lib/plans";

const PLAN_RANK: Record<PlanId, number> = {
  FREE: 0,
  TEAM: 1,
  BUSINESS: 2,
  ENTERPRISE: 3,
};

export type BillingQuote = {
  dueTodayCents: number;
  nextRenewalCents: number;
  deferredNote: string | null;
};

function periodFraction(
  start: Date | null,
  end: Date | null,
  now: Date,
): number {
  if (!start || !end) return 1;
  const total = end.getTime() - start.getTime();
  if (total <= 0) return 1;
  const left = Math.max(0, end.getTime() - now.getTime());
  return Math.min(1, left / total);
}

/** When the quoted amount is collected. */
export type BillingCharge = "today" | "next_invoice" | "none";

export function billingChargeTiming(opts: {
  dueCents: number;
  hasSubscription: boolean;
  covered: boolean;
  nextPlan: PlanId;
  nextSeats: number;
}): BillingCharge {
  if (opts.covered) return "none";
  // A live subscription prorates onto its next invoice, if anything is added.
  if (opts.hasSubscription) return opts.dueCents > 0 ? "next_invoice" : "none";
  // Without one, the change opens a checkout, except Free's included seats.
  const included = opts.nextPlan === "FREE" && seatPortionCents(opts.nextSeats) === 0;
  // A full discount or a plan code can leave nothing to collect at checkout.
  return included || opts.dueCents === 0 ? "none" : "today";
}

export const BILLING_CHARGE_LABEL: Record<BillingCharge, string> = {
  today: "Due today",
  next_invoice: "Prorated, on your next invoice",
  none: "Nothing to pay now",
};

type CompTerms = { compAllPlans: boolean; discountEndsAt: Date | null };

/** A plan code that still applies: for good, or before its end date. */
export function compActive(billing: CompTerms | null | undefined, now = new Date()) {
  if (!billing?.compAllPlans) return false;
  return !billing.discountEndsAt || billing.discountEndsAt > now;
}

/** A timed plan code past its end date. Treat it as gone, cleared or not. */
export function compEnded(billing: CompTerms | null | undefined, now = new Date()) {
  return Boolean(billing?.compAllPlans) && !compActive(billing, now);
}

/**
 * A plan code covers the whole bill: for good, or until its end date while no
 * card subscription exists to carry the change.
 */
export function coveredByPlanCode(
  billing:
    | {
        compAllPlans: boolean;
        discountEndsAt: Date | null;
        stripeSubscriptionId: string | null;
      }
    | null
    | undefined,
  now = new Date(),
) {
  if (!billing || !compActive(billing, now)) return false;
  return !billing.discountEndsAt || !billing.stripeSubscriptionId;
}

/** Pre-tax amounts for a plan or seat change on the one workspace subscription. */
export function quoteBillingChange(opts: {
  currentPlan: PlanId;
  currentSeats: number;
  nextPlan: PlanId;
  nextSeats: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  now?: Date;
}): BillingQuote {
  const now = opts.now ?? new Date();
  const nextRenewalCents = totalPeriodCents(
    opts.nextPlan,
    opts.nextSeats,
    "MONTHLY",
  );
  const firstCharge =
    !opts.periodEnd ||
    (opts.currentPlan === "FREE" && seatPortionCents(opts.currentSeats) === 0);
  if (firstCharge) {
    return {
      dueTodayCents: nextRenewalCents,
      nextRenewalCents,
      deferredNote: null,
    };
  }

  const fraction = periodFraction(opts.periodStart, opts.periodEnd, now);
  const baseIncrease = Math.max(
    0,
    baseFeeCents(opts.nextPlan, "MONTHLY") -
      baseFeeCents(opts.currentPlan, "MONTHLY"),
  );
  const seatIncrease = Math.max(
    0,
    seatPortionCents(opts.nextSeats) - seatPortionCents(opts.currentSeats),
  );
  const dueTodayCents = Math.round((baseIncrease + seatIncrease) * fraction);

  const notes: string[] = [];
  if (PLAN_RANK[opts.nextPlan] < PLAN_RANK[opts.currentPlan]) {
    notes.push(
      `${PLANS[opts.nextPlan].name} starts at the next payment. You keep ${PLANS[opts.currentPlan].name} until then.`,
    );
  }
  if (opts.nextSeats < opts.currentSeats) {
    const dropped = opts.currentSeats - opts.nextSeats;
    notes.push(
      dropped === 1
        ? "That seat stays active until the next payment and is left off that bill."
        : `Those ${dropped} seats stay active until the next payment and are left off that bill.`,
    );
  }

  return {
    dueTodayCents,
    nextRenewalCents,
    deferredNote: notes.length > 0 ? notes.join(" ") : null,
  };
}
