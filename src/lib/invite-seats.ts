import {
  PLANS,
  SEAT_FREE_INCLUDED,
  type PlanId,
} from "./plans";

export const FREE_INCLUDED_SEAT_UPSELL =
  "Free includes 5 people. Buy up to 5 more seats on Billing for $2.50 each, or upgrade to Team.";

export const FREE_PLAN_SEAT_CAP =
  "Free allows 10 people. Upgrade to Team to add more.";

export type InviteSeatInput = {
  plan: PlanId;
  memberCount: number;
  pendingInviteCount: number;
  seatQuantity: number;
  maxSeats: number | null;
};

/** Seats this workspace can fill right now, including purchased Free extras. */
export function inviteSeatCap(
  plan: PlanId,
  seatQuantity: number,
  maxSeats: number | null,
): number {
  const billed =
    plan === "FREE"
      ? Math.max(seatQuantity, SEAT_FREE_INCLUDED)
      : seatQuantity;
  if (maxSeats == null) return billed;
  return Math.min(maxSeats, billed);
}

export function reservedSeatCount(
  memberCount: number,
  pendingInviteCount: number,
): number {
  return memberCount + pendingInviteCount;
}

export function seatUsageLabel(input: InviteSeatInput): string {
  const cap = inviteSeatCap(input.plan, input.seatQuantity, input.maxSeats);
  const members =
    input.memberCount === 1 ? "1 member" : `${input.memberCount} members`;
  const pending =
    input.pendingInviteCount === 1
      ? "1 pending invite"
      : `${input.pendingInviteCount} pending invites`;
  const seats = cap === 1 ? "1 seat" : `${cap} seats`;
  return `${members} · ${pending} · ${seats}`;
}

function planCapMessage(plan: PlanId, maxSeats: number): string {
  if (plan === "FREE") return FREE_PLAN_SEAT_CAP;
  return `This plan allows up to ${maxSeats} seats. Upgrade the plan to add more people.`;
}

/** True when another invite cannot be accepted without buying seats or upgrading. */
export function inviteWouldExceedCap(input: InviteSeatInput): boolean {
  const reserved = reservedSeatCount(
    input.memberCount,
    input.pendingInviteCount,
  );
  const cap = inviteSeatCap(input.plan, input.seatQuantity, input.maxSeats);
  if (reserved < cap) return false;
  if (input.maxSeats != null && reserved >= input.maxSeats) return true;
  if (input.plan === "FREE" && input.seatQuantity <= SEAT_FREE_INCLUDED) {
    return true;
  }
  return false;
}

/**
 * Warning shown before an invite is sent when members + pending invites
 * already fill the current seat allowance.
 */
export function inviteSeatWarning(input: InviteSeatInput): string | null {
  const reserved = reservedSeatCount(
    input.memberCount,
    input.pendingInviteCount,
  );
  const cap = inviteSeatCap(input.plan, input.seatQuantity, input.maxSeats);
  if (reserved < cap) return null;

  if (input.maxSeats != null && reserved >= input.maxSeats) {
    return planCapMessage(input.plan, input.maxSeats);
  }
  if (input.plan === "FREE" && input.seatQuantity <= SEAT_FREE_INCLUDED) {
    return FREE_INCLUDED_SEAT_UPSELL;
  }
  return `This workspace is using all ${cap} seats, including pending invites. Another invite will add a billed seat.`;
}

export function planMaxSeats(plan: PlanId): number | null {
  return PLANS[plan].maxSeats;
}
