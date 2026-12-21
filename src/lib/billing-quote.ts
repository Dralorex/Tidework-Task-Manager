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
