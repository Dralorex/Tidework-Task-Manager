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

/** Owners see payment events. Org master admins can pay even when they do not own that workspace. */
export function canViewPaymentCalendarEvent(opts: {
  membershipRole: string;
  isMasterWorkspace: boolean;
}) {
  if (opts.membershipRole === "OWNER") return true;
  return opts.isMasterWorkspace && opts.membershipRole === "ADMIN";
}

export function paymentCalendarBillingWorkspaceIds(input: {
  memberships: Array<{
    workspaceId: string;
    role: string;
    workspace: { archivedAt: Date | null; organizationId: string | null };
  }>;
  paymentScopeIds: string[];
  masterByOrg: Map<string, string | null>;
}) {
  const payableMemberships = input.memberships.filter(
    (membership) =>
      !membership.workspace.archivedAt &&
      input.paymentScopeIds.includes(membership.workspaceId),
  );
  return [
    ...new Set(
      payableMemberships.flatMap((membership) => {
        const masterId = membership.workspace.organizationId
          ? input.masterByOrg.get(membership.workspace.organizationId)
          : null;
        const billingId = masterId ?? membership.workspaceId;
        const billingMembership = input.memberships.find(
          (row) => row.workspaceId === billingId,
        );
        if (!billingMembership) return [];
        if (
          !canViewPaymentCalendarEvent({
            membershipRole: billingMembership.role,
            isMasterWorkspace: Boolean(masterId),
          })
        ) {
          return [];
        }
        return [billingId];
      }),
    ),
  ];
}
