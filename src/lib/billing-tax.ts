import "server-only";
import { getStripe } from "@/lib/stripe";
import { SAAS_TAX_CODE } from "@/lib/billing-sync";

export async function estimateTaxCents(
  amountCents: number,
  address: { country: string; region: string },
): Promise<number | null> {
  if (amountCents <= 0) return 0;
  const stripe = getStripe();
  if (!stripe) return null;
  if (!address.country.trim()) return null;
  try {
    const calc = await stripe.tax.calculations.create({
      currency: "usd",
      customer_details: {
        address: {
          country: address.country.trim().toUpperCase(),
          state: address.region.trim() || undefined,
        },
        address_source: "billing",
      },
      line_items: [
        {
          amount: amountCents,
          reference: "rowgon",
          tax_code: SAAS_TAX_CODE,
          tax_behavior: "exclusive",
        },
      ],
    });
    return calc.tax_amount_exclusive;
  } catch (err) {
    console.error("[billing:tax]", err);
    return null;
  }
}
