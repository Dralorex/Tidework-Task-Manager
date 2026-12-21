import { parseDateOnly, zonedDayKey } from "@/lib/calendar-date";

export type PaymentCalendarSource = {
  currentPeriodEnd: Date | null;
  stripeSubscriptionId: string | null;
  cancelAtPeriodEnd: boolean;
  compAllPlans: boolean;
  discountEndsAt: Date | null;
};

/** Next charge day in the viewer's timezone, or null when nothing will be billed. */
export function nextPaymentDayKey(
  billing: PaymentCalendarSource,
  timeZone: string,
) {
  if (!billing.currentPeriodEnd || !billing.stripeSubscriptionId) return null;
  if (billing.cancelAtPeriodEnd) return null;
  if (billing.compAllPlans && !billing.discountEndsAt) return null;
  return zonedDayKey(billing.currentPeriodEnd, timeZone);
}

export function nextPaymentCalendarDate(
  billing: PaymentCalendarSource,
  timeZone: string,
) {
  const day = nextPaymentDayKey(billing, timeZone);
  return day ? parseDateOnly(day) : null;
}
