/** Confirmed Phase 1 seat ladder (overrides older $5/$10/$15 draft). */
export const SEAT_FREE_INCLUDED = 5;

export type PlanId = "FREE" | "TEAM" | "BUSINESS" | "ENTERPRISE";
export type BillingInterval = "MONTHLY" | "YEARLY";

export type PlanDefinition = {
  id: PlanId;
  name: string;
  /** Monthly base fee in USD cents. */
  baseMonthlyCents: number;
  /** Max full-active seats (null = unlimited / typed). */
  maxSeats: number | null;
  maxCustomRoles: number | null;
  maxGroupChats: number | null;
  /**
   * Placeholder for future file-sharing / upload storage.
   * Third pool, not shipped. Do not enforce or publish until file sharing ships.
   */
  storageBytes: number;
  features: {
    audit: boolean;
    bulkAdmin: boolean;
    calendarSync: boolean;
    fullExport: boolean;
    sso: boolean;
    unlimitedGroupChats: boolean;
  };
};

export const PLANS: Record<PlanId, PlanDefinition> = {
  FREE: {
    id: "FREE",
    name: "Free",
    baseMonthlyCents: 0,
    maxSeats: 10,
    maxCustomRoles: 2,
    maxGroupChats: 1,
    storageBytes: 0, // placeholder: file sharing not shipped
    features: {
      audit: false,
      bulkAdmin: false,
      calendarSync: false,
      fullExport: false,
      sso: false,
      unlimitedGroupChats: false,
    },
  },
  TEAM: {
    id: "TEAM",
    name: "Team",
    baseMonthlyCents: 1200,
    maxSeats: 25,
    maxCustomRoles: 10,
    maxGroupChats: null,
    storageBytes: 5 * 1024 * 1024 * 1024, // placeholder: file sharing not shipped
    features: {
      audit: false,
      bulkAdmin: false,
      calendarSync: false,
      fullExport: false,
      sso: false,
      unlimitedGroupChats: true,
    },
  },
  BUSINESS: {
    id: "BUSINESS",
    name: "Business",
    baseMonthlyCents: 3000,
    maxSeats: 100,
    maxCustomRoles: null,
    maxGroupChats: null,
    storageBytes: 50 * 1024 * 1024 * 1024, // placeholder: file sharing not shipped
    features: {
      audit: true,
      bulkAdmin: true,
      calendarSync: true,
      fullExport: true,
      sso: false,
      unlimitedGroupChats: true,
    },
  },
  ENTERPRISE: {
    id: "ENTERPRISE",
    name: "Enterprise",
    baseMonthlyCents: 8000,
    maxSeats: null,
    maxCustomRoles: null,
    maxGroupChats: null,
    storageBytes: 100 * 1024 * 1024 * 1024, // placeholder: file sharing not shipped
    features: {
      audit: true,
      bulkAdmin: true,
      calendarSync: true,
      fullExport: true,
      sso: true,
      unlimitedGroupChats: true,
    },
  },
};

/**
 * Seat portion only (USD cents / month), ascending ladder:
 * 1–5 free, 6–25 @ $2.50, 26–100 @ $5, 101+ @ $10.
 */
export function seatPortionCents(seatCount: number): number {
  const n = Math.max(0, Math.floor(seatCount));
  if (n <= SEAT_FREE_INCLUDED) return 0;
  if (n <= 25) return (n - SEAT_FREE_INCLUDED) * 250;
  if (n <= 100) return 20 * 250 + (n - 25) * 500;
  return 20 * 250 + 75 * 500 + (n - 100) * 1000;
}

export function baseFeeCents(plan: PlanId, interval: BillingInterval): number {
  const monthly = PLANS[plan].baseMonthlyCents;
  if (plan === "FREE") return 0;
  // Yearly = 10 × monthly (~2 months free).
  return interval === "YEARLY" ? monthly * 10 : monthly;
}

/** Total plan charge for a period in cents (base + seats; seats always monthly-equivalent × 10 on yearly). */
export function totalPeriodCents(
  plan: PlanId,
  seats: number,
  interval: BillingInterval,
): number {
  const seatMonthly = seatPortionCents(seats);
  const seatsCharge = interval === "YEARLY" ? seatMonthly * 10 : seatMonthly;
  return baseFeeCents(plan, interval) + seatsCharge;
}

const MB = 1024 * 1024;

/** Task-history pool: starting amount plus 8 MB for each seat still on the bill. */
export function taskHistoryAllowanceBytes(plan: PlanId, seats: number): number {
  const startMb = { FREE: 16, TEAM: 64, BUSINESS: 256, ENTERPRISE: 512 }[plan];
  return (startMb + 8 * Math.max(0, Math.floor(seats))) * MB;
}

/** Workspace chat pool before attachments. Friend chats are not included. */
export function chatAllowanceBytes(plan: PlanId): number {
  return {
    FREE: 100 * MB,
    TEAM: 1024 * MB,
    BUSINESS: 5 * 1024 * MB,
    ENTERPRISE: 10 * 1024 * MB,
  }[plan];
}

export function formatUsdFromCents(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

export function isPaidPlan(plan: PlanId): boolean {
  return plan !== "FREE";
}

/** Checkout must cover everyone already in the workspace and stay inside the plan cap. */
export function checkoutSeatError(
  plan: PlanId,
  seats: number,
  memberCount: number,
) {
  const max = PLANS[plan].maxSeats;
  if (max != null && memberCount > max) {
    return `${PLANS[plan].name} allows up to ${max} people. Remove members or choose a higher plan.`;
  }
  if (seats < memberCount) {
    return `Seats must cover the ${memberCount} people already in this workspace.`;
  }
  if (max != null && seats > max) {
    return `${PLANS[plan].name} allows up to ${max} seats.`;
  }
  return null;
}

/** Quote and Checkout stay off for zero seats, a short seat count, or a plan cap. */
export function checkoutQuoteError(
  plan: PlanId,
  seats: number,
  memberCount: number,
) {
  if (!Number.isFinite(seats) || seats < 1) {
    return "Enter at least 1 seat.";
  }
  return checkoutSeatError(plan, Math.floor(seats), memberCount);
}

export const PLAN_IDS: PlanId[] = ["FREE", "TEAM", "BUSINESS", "ENTERPRISE"];

export const SEAT_PRICE_TIERS = [
  { from: 1, to: 5, monthlyCents: 0 },
  { from: 6, to: 25, monthlyCents: 250 },
  { from: 26, to: 100, monthlyCents: 500 },
  { from: 101, to: null, monthlyCents: 1000 },
] as const;

export function monthlyTotalCents(plan: PlanId, seats: number): number {
  return totalPeriodCents(plan, seats, "MONTHLY");
}

export function formatStorageBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    const gb = bytes / (1024 * 1024 * 1024);
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function seatCapLabel(plan: PlanId): string {
  const max = PLANS[plan].maxSeats;
  return max == null ? "Unlimited seats" : `Up to ${max} seats`;
}

export function customRoleLabel(plan: PlanId): string {
  const max = PLANS[plan].maxCustomRoles;
  return max == null ? "Unlimited custom roles" : `${max} custom roles`;
}

export function groupChatLabel(plan: PlanId): string {
  const max = PLANS[plan].maxGroupChats;
  return max == null ? "Unlimited group chats" : `${max} group chat`;
}

/** Task-history allowance at the included 5 seats, plus the per-seat growth. */
export function taskHistoryLabel(plan: PlanId, seats = SEAT_FREE_INCLUDED): string {
  return formatStorageBytes(taskHistoryAllowanceBytes(plan, seats));
}

export function chatStorageLabel(plan: PlanId): string {
  return formatStorageBytes(chatAllowanceBytes(plan));
}

export function seatLadderSummary(): string {
  return "Seats 1–5 are included. Seats 6–25 are $2.50 each per month, seats 26–100 are $5 each, and seats 101 and up are $10 each.";
}

export function parsePlanId(value: string | null | undefined): PlanId | null {
  if (!value) return null;
  const v = value.toUpperCase();
  if (v === "FREE" || v === "TEAM" || v === "BUSINESS" || v === "ENTERPRISE") {
    return v;
  }
  return null;
}
