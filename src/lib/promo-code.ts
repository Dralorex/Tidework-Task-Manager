import { randomBytes } from "node:crypto";

export const PROMO_KIND_ALL_PLANS = "all_plans";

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

export function normalizePromoCode(raw: string) {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}
