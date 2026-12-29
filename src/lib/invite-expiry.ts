import "server-only";
import { prisma } from "@/lib/db";
import {
  countOrgPendingInvites,
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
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
  const billedSeats = occupied;
  if (billing.seatQuantity > billedSeats) {
    const { fenceCurrentSeatOp, currentSeatOp, withBillingSeatSerialization } =
      await import("@/lib/billing-sync");
    await withBillingSeatSerialization(billingWorkspaceId, async () => {
      await fenceCurrentSeatOp(billingWorkspaceId);
      const fence = currentSeatOp()?.fence;
      if (fence == null) throw new Error("Seat change is missing its billing lock.");
      const shrunk = await prisma.workspaceBilling.updateMany({
        where: {
          workspaceId: billingWorkspaceId,
          seatQuantity: billing.seatQuantity,
          seatSyncFence: fence,
        },
        data: { seatQuantity: billedSeats },
      });
      if (shrunk.count === 0) {
        throw new Error("Seat shrink was overtaken.");
      }
    });
  }
  if (billing.stripeSubscriptionId && !billing.compAllPlans) {
    await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
  }
}

export async function expirePendingInvites() {
  const failedReleaseIds = (
    await prisma.seatBump.findMany({
      where: { compensatedAt: null, inviteId: { not: null } },
      select: { inviteId: true },
    })
  )
    .map((row) => row.inviteId)
    .filter((id): id is string => Boolean(id));
  const expired = await prisma.invite.findMany({
    where: {
      expiresAt: { lte: new Date() },
      OR: [
        { status: "PENDING" },
        ...(failedReleaseIds.length > 0
          ? [{ status: "EXPIRED" as const, id: { in: failedReleaseIds } }]
          : []),
      ],
    },
    select: { id: true, workspaceId: true, status: true },
  });
  let released = 0;
  for (const invite of expired) {
    try {
      try {
        await releaseInviteSeat(invite.id, invite.workspaceId);
      } catch (firstError) {
        await releaseInviteSeat(invite.id, invite.workspaceId).catch(() => {
          throw firstError;
        });
      }
      if (invite.status === "PENDING") {
        const updated = await prisma.invite.updateMany({
          where: { id: invite.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });
        if (updated.count !== 1) continue;
      }
      released += 1;
    } catch (error) {
      console.error("[invite:expire]", invite.id, error);
    }
  }
  return released;
}
