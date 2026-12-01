export type TaxUse = "personal" | "business";

/** Stripe product tax codes for hosted software. */
export const TAX_CODE: Record<TaxUse, string> = {
  personal: "txcd_10103000",
  business: "txcd_10103001",
};

export function parseTaxUse(value: string | null | undefined): TaxUse {
  return value === "personal" ? "personal" : "business";
}

/** Countries where a business customer may need to see VAT. */
const VAT_COUNTRIES = new Set([
  // European Union
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  // Other places that charge VAT and use a VAT number
  "GB",
  "UK",
  "NO",
  "CH",
  "IS",
  "LI",
]);

export function normalizeCountry(country: string): string {
  const code = country.trim().toUpperCase();
  return code === "UK" ? "GB" : code;
}

/** True when this place uses VAT, so Checkout may ask for a VAT number. */
export function isVatCountry(country: string): boolean {
  return VAT_COUNTRIES.has(normalizeCountry(country));
}

/** Word to show next to a tax amount. Only used when the amount is above zero. */
export function taxLabel(country: string): "VAT" | "sales tax" | "tax" {
  const code = normalizeCountry(country);
  if (isVatCountry(code)) return "VAT";
  if (code === "US") return "sales tax";
  return "tax";
}
