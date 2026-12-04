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

/** Stripe fields for the limits that are actually set. Unlimited values are left off. */
export function stripeCouponLimitFields(promo: {
  durationMonths: number;
  maxRedemptions: number;
  expiresAt: Date | null;
}) {
  const fields: {
    duration: "repeating" | "forever";
    duration_in_months?: number;
    max_redemptions?: number;
    redeem_by?: number;
  } = {
    duration: promo.durationMonths > 0 ? "repeating" : "forever",
  };
  if (promo.durationMonths > 0) fields.duration_in_months = promo.durationMonths;
  if (promo.maxRedemptions > 0) fields.max_redemptions = promo.maxRedemptions;
  if (promo.expiresAt) fields.redeem_by = Math.floor(promo.expiresAt.getTime() / 1000);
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
