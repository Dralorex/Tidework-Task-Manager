import "server-only";
import { prisma } from "@/lib/db";
import {
  countOrgPendingInvites,
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
/**
 * Release what a declined or expired invite added above purchased capacity.
 * Never goes below purchased capacity or below members plus open reservations.
 */
export async function releaseInviteSeat(inviteId: string, workspaceId: string) {
  const {
    enqueueSeatSyncRetry,
    fenceCurrentSeatOp,
    currentSeatOp,
    reconcileSubscriptionSeatsToDb,
    setSeatsAbovePurchased,
    withBillingSeatSerialization,
  } = await import("@/lib/billing-sync");
  const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
  const exists = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: { id: true },
  });
  if (!exists) return;
  await withBillingSeatSerialization(billingWorkspaceId, async () => {
    await fenceCurrentSeatOp(billingWorkspaceId);
    const fence = currentSeatOp()?.fence;
    if (fence == null) throw new Error("Seat change is missing its billing lock.");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
      const billing = await tx.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: billingWorkspaceId },
        select: { seatQuantity: true },
      });
      const outstanding = await tx.seatBump.aggregate({
        where: { workspaceId: billingWorkspaceId, compensatedAt: null },
        _sum: { amount: true },
      });
      const above = outstanding._sum.amount ?? 0;
      if (above === 0) return;
      const entitlements = await getWorkspaceEntitlements(workspaceId, tx);
      const occupied =
        entitlements.memberCount + (await countOrgPendingInvites(workspaceId, tx));
      const next = Math.min(
        billing.seatQuantity,
        Math.max(billing.seatQuantity - above, occupied),
      );
      if (next < billing.seatQuantity) {
        const shrunk = await tx.workspaceBilling.updateMany({
          where: { workspaceId: billingWorkspaceId, seatSyncFence: fence },
          data: { seatQuantity: next },
        });
        if (shrunk.count !== 1) throw new Error("Seat shrink was overtaken.");
        await setSeatsAbovePurchased(
          billingWorkspaceId,
          above - (billing.seatQuantity - next),
          tx,
        );
      }
      // What another reservation still needs is no longer this invite's.
      await tx.seatBump.updateMany({
        where: { inviteId, compensatedAt: null },
        data: { inviteId: null },
      });
    });
  });
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: { stripeSubscriptionId: true, compAllPlans: true },
  });
  if (billing?.stripeSubscriptionId && !billing.compAllPlans) {
    try {
      await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
    } catch (error) {
      await enqueueSeatSyncRetry(billingWorkspaceId, error);
      throw error;
    }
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
      OR: [
        { status: "PENDING", expiresAt: { lte: new Date() } },
        // A release that failed leaves its bump on the invite. Try it again.
        { status: { in: ["EXPIRED", "DECLINED"] }, id: { in: failedReleaseIds } },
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
