import "server-only";
import { prisma } from "@/lib/db";
import {
  countOrgPendingInvites,
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
import { SEAT_FREE_INCLUDED } from "@/lib/plans";

export async function releaseInviteSeat(inviteId: string, workspaceId: string) {
  const { compensateInviteBump, reconcileSubscriptionSeatsToDb } = await import(
    "@/lib/billing-sync"
  );
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  await compensateInviteBump(inviteId);
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: {
      seatQuantity: true,
      stripeSubscriptionId: true,
      compAllPlans: true,
    },
  });
  if (!billing) return;
  const entitlements = await getWorkspaceEntitlements(workspaceId);
  const pending = await countOrgPendingInvites(workspaceId);
  const occupied = entitlements.memberCount + pending;
  const billedSeats = Math.max(occupied, SEAT_FREE_INCLUDED);
  if (billing.seatQuantity > billedSeats) {
    await prisma.workspaceBilling.update({
      where: { workspaceId: billingWorkspaceId },
      data: { seatQuantity: billedSeats },
    });
  }
  if (billing.stripeSubscriptionId && !billing.compAllPlans) {
    await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
  }
}

export async function expirePendingInvites() {
  const expired = await prisma.invite.findMany({
    where: { status: "PENDING", expiresAt: { lte: new Date() } },
    select: { id: true, workspaceId: true },
  });
  let released = 0;
  for (const invite of expired) {
    try {
      const updated = await prisma.invite.updateMany({
        where: { id: invite.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      if (updated.count !== 1) continue;
      await releaseInviteSeat(invite.id, invite.workspaceId);
      released += 1;
    } catch (error) {
      console.error("[invite:expire]", invite.id, error);
    }
  }
  return released;
}
