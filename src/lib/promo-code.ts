import { randomBytes } from "node:crypto";

export const PROMO_KIND_ALL_PLANS = "all_plans";
export const PROMO_KIND_DISCOUNT = "discount";

export function addMonths(from: Date, months: number) {
  const next = new Date(from);
  next.setMonth(next.getMonth() + months);
  return next;
}

/** Months of discount still ahead, including a partial last month. */
export function discountMonthsLeft(endsAt: Date | null, now = new Date()) {
  if (!endsAt) return 0;
  if (endsAt.getTime() <= now.getTime()) return 0;
  const months =
    (endsAt.getFullYear() - now.getFullYear()) * 12 +
    (endsAt.getMonth() - now.getMonth());
  return Math.max(1, months);
}

export function discountedCents(cents: number, percent: number) {
  const off = Math.min(100, Math.max(0, Math.round(percent)));
  return Math.round((cents * (100 - off)) / 100);
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A one-time code. The raw value is shown once, then stored on PromoCode. */
export function generatePromoCode() {
  const bytes = randomBytes(8);
  let body = "";
  for (let i = 0; i < bytes.length; i += 1) {
    body += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return `ROWGON-${body}`;
}

export const PROMO_CODE_MAX = 24;

/** Trim only. The saved code keeps whatever was typed, up to 24 characters. */
export function normalizePromoCode(raw: string) {
  return raw.trim();
}

/**
 * The first limit that blocks a redeem. A 0 cap is unlimited and is skipped.
 * A hit on any other limit still stops the code.
 */
export function firstCodeLimit(input: {
  active: boolean;
  expiresAt: Date | null;
  workspaceAlreadyUsed: boolean;
  maxPerUser: number;
  usedByAccount: number;
  maxRedemptions: number;
  redemptionCount: number;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  if (!input.active) return "That code can't be used.";
  if (input.expiresAt && input.expiresAt.getTime() <= now.getTime()) {
    return "That code is no longer available.";
  }
  if (input.workspaceAlreadyUsed) return "This workspace already used that code.";
  if (input.maxPerUser > 0 && input.usedByAccount >= input.maxPerUser) {
    return input.maxPerUser <= 1
      ? "This account has already used that code."
      : `This account has already used that code ${input.usedByAccount} times.`;
  }
  if (input.maxRedemptions > 0 && input.redemptionCount >= input.maxRedemptions) {
    return "That code has reached its use limit.";
  }
  return null;
}

const DENVER = "America/Denver";

function denverClock(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: DENVER,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/** Last moment of that calendar day in Denver, including the last millisecond. */
export function endOfDenverDay(isoDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return null;
  let utc = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  for (let i = 0; i < 4; i += 1) {
    const shown = denverClock(new Date(utc));
    const shownAsUtc = Date.UTC(
      shown.year,
      shown.month - 1,
      shown.day,
      shown.hour,
      shown.minute,
      shown.second,
      999,
    );
    const wanted = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
    const diff = wanted - shownAsUtc;
    if (diff === 0) break;
    utc += diff;
  }
  const ends = new Date(utc);
  return Number.isNaN(ends.getTime()) ? null : ends;
}

/**
 * Stripe fields for the limits that belong on the coupon.
 * The last day to redeem is enforced when the code is used, so a workspace
 * that already redeemed can still check out after that day.
 * Unlimited values are left off.
 */
export function stripeCouponLimitFields(promo: {
  durationMonths: number;
  maxRedemptions: number;
}) {
  const fields: {
    duration: "repeating" | "forever";
    duration_in_months?: number;
    max_redemptions?: number;
  } = {
    duration: promo.durationMonths > 0 ? "repeating" : "forever",
  };
  if (promo.durationMonths > 0) fields.duration_in_months = promo.durationMonths;
  if (promo.maxRedemptions > 0) fields.max_redemptions = promo.maxRedemptions;
  return fields;
}

export function percentDiscountActive(
  billing: {
    discountPercent?: number | null;
    discountEndsAt?: Date | null;
    compAllPlans?: boolean | null;
  } | null | undefined,
  now = new Date(),
) {
  if (!billing || billing.compAllPlans) return false;
  const percent = billing.discountPercent ?? 0;
  if (percent <= 0) return false;
  if (!billing.discountEndsAt) return true;
  return billing.discountEndsAt.getTime() > now.getTime();
}
