import { compActive } from "@/lib/billing-quote";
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
  const settle = (client: Pick<typeof prisma, "invite">) =>
    client.invite.updateMany({
      where: { id: inviteId },
      data: { seatReleasePendingAt: null },
    });
  if (!exists) {
    await settle(prisma);
    return;
  }
  // The queued Stripe sync this release wrote, if it lowered anything.
  let queued: { id: string; updatedAt: Date } | null = null;
  await withBillingSeatSerialization(billingWorkspaceId, async () => {
    await fenceCurrentSeatOp(billingWorkspaceId);
    const fence = currentSeatOp()?.fence;
    if (fence == null) throw new Error("Seat change is missing its billing lock.");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
      const billing = await tx.workspaceBilling.findUniqueOrThrow({
        where: { workspaceId: billingWorkspaceId },
        select: { seatQuantity: true, stripeSubscriptionId: true, compAllPlans: true, discountEndsAt: true },
      });
      const outstanding = await tx.seatBump.aggregate({
        where: { workspaceId: billingWorkspaceId, compensatedAt: null },
        _sum: { amount: true },
      });
      const above = outstanding._sum.amount ?? 0;
      if (above === 0) {
        await settle(tx);
        return;
      }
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
        if (billing.stripeSubscriptionId && !compActive(billing)) {
          // Written with the shrink: Stripe catches up even if nothing below runs.
          queued = await tx.seatSyncOutbox.upsert({
            where: { workspaceId: billingWorkspaceId },
            create: { workspaceId: billingWorkspaceId },
            update: { attempts: 0, lastError: null },
          });
        }
      }
      // What another reservation still needs is no longer this invite's.
      await tx.seatBump.updateMany({
        where: { inviteId, compensatedAt: null },
        data: { inviteId: null },
      });
      await settle(tx);
    });
  });
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: billingWorkspaceId },
    select: { stripeSubscriptionId: true, compAllPlans: true, discountEndsAt: true },
  });
  if (billing?.stripeSubscriptionId && !compActive(billing)) {
    try {
      await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
    } catch (error) {
      await enqueueSeatSyncRetry(billingWorkspaceId, error).catch(() => {});
      throw error;
    }
  }
  const sent = queued as { id: string; updatedAt: Date } | null;
  if (sent) {
    // A newer change re-stamps the row, and then it stays queued.
    await prisma.seatSyncOutbox.deleteMany({
      where: { id: sent.id, updatedAt: sent.updatedAt },
    });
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
        // A release that never finished, whether or not the invite holds a bump.
        { status: { in: ["EXPIRED", "DECLINED"] }, seatReleasePendingAt: { not: null } },
        // Rows from before that marker: the bump is still on the invite.
        { status: { in: ["EXPIRED", "DECLINED"] }, id: { in: failedReleaseIds } },
      ],
    },
    select: { id: true, workspaceId: true, status: true },
  });
  // A bump whose invite row is gone has nothing left to hold its seat.
  const known = await prisma.invite.findMany({
    where: { id: { in: failedReleaseIds } },
    select: { id: true },
  });
  const knownIds = new Set(known.map((row) => row.id));
  const orphans = await prisma.seatBump.findMany({
    where: {
      compensatedAt: null,
      inviteId: { in: failedReleaseIds.filter((id) => !knownIds.has(id)) },
    },
    select: { inviteId: true, workspaceId: true },
    distinct: ["inviteId"],
  });
  for (const orphan of orphans) {
    expired.push({
      id: orphan.inviteId as string,
      workspaceId: orphan.workspaceId,
      status: "EXPIRED",
    });
  }
  let released = 0;
  for (const invite of expired) {
    try {
      if (invite.status === "PENDING") {
        await prisma.invite.updateMany({
          where: { id: invite.id, status: "PENDING" },
          data: { seatReleasePendingAt: new Date() },
        });
      }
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
