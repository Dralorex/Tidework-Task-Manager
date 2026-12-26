import "server-only";
import { prisma } from "@/lib/db";
import {
  PLANS,
  SEAT_FREE_INCLUDED,
  type PlanId,
  type PlanDefinition,
  isPaidPlan,
} from "@/lib/plans";
import {
  FREE_INCLUDED_SEAT_UPSELL,
  FREE_PLAN_SEAT_CAP,
  inviteSeatCap,
} from "@/lib/invite-seats";
import type { BillingStatus, PlanId as DbPlanId } from "@/generated/prisma/client";

export type WorkspaceEntitlements = {
  workspaceId: string;
  plan: PlanId;
  status: BillingStatus;
  seatQuantity: number;
  memberCount: number;
  customRoleCount: number;
  groupChatCount: number;
  definition: PlanDefinition;
  /** True when past_due but still inside grace window. */
  inPaymentGrace: boolean;
  /** Paid features usable (active or grace). */
  billingOk: boolean;
  caps: {
    maxSeats: number | null;
    maxCustomRoles: number | null;
    maxGroupChats: number | null;
    storageBytes: number;
  };
};

async function ensureBillingRow(workspaceId: string) {
  return prisma.workspaceBilling.upsert({
    where: { workspaceId },
    create: {
      workspaceId,
      plan: "FREE",
      status: "ACTIVE",
      seatQuantity: SEAT_FREE_INCLUDED,
    },
    update: {},
  });
}

export async function resolveBillingWorkspaceId(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organizationId: true,
      organization: { select: { masterWorkspaceId: true } },
    },
  });
  return {
    billingWorkspaceId:
      workspace?.organization?.masterWorkspaceId ?? workspaceId,
    organizationId: workspace?.organizationId ?? null,
  };
}

export async function countOrgPendingInvites(
  workspaceId: string,
  client: Pick<typeof prisma, "invite" | "workspace"> = prisma,
) {
  const { organizationId } = await resolveBillingWorkspaceId(workspaceId);
  if (!organizationId) {
    return client.invite.count({
      where: {
        workspaceId,
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
    });
  }
  const workspaces = await client.workspace.findMany({
    where: { organizationId, pendingDeleteAt: null },
    select: { id: true },
  });
  return client.invite.count({
    where: {
      workspaceId: { in: workspaces.map((row) => row.id) },
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
  });
}

export async function getWorkspaceEntitlements(
  workspaceId: string,
): Promise<WorkspaceEntitlements> {
  const { billingWorkspaceId, organizationId } =
    await resolveBillingWorkspaceId(workspaceId);
  const workspace = organizationId ? { organizationId } : null;
  const billing = await ensureBillingRow(billingWorkspaceId);
  const [memberCount, customRoleCount, groupChatCount] = await Promise.all([
    workspace?.organizationId
      ? prisma.membership
          .findMany({
            where: {
              workspace: {
                organizationId: workspace.organizationId,
                pendingDeleteAt: null,
              },
            },
            distinct: ["userId"],
            select: { userId: true },
          })
          .then((rows) => rows.length)
      : prisma.membership.count({ where: { workspaceId } }),
    prisma.workspaceRole.count({ where: { workspaceId } }),
    prisma.chatGroup.count({
      where: { workspaceId, isDirect: false, isSideChat: false },
    }),
  ]);

  const plan = billing.plan as PlanId;
  const definition = PLANS[plan];
  const now = Date.now();
  const inPaymentGrace = Boolean(
    billing.paymentGraceUntil && billing.paymentGraceUntil.getTime() > now,
  );
  const billingOk =
    billing.status === "ACTIVE" ||
    billing.status === "INCOMPLETE" ||
    (billing.status === "PAST_DUE" && inPaymentGrace);

  return {
    workspaceId,
    plan,
    status: billing.status,
    seatQuantity: billing.seatQuantity,
    memberCount,
    customRoleCount,
    groupChatCount,
    definition,
    inPaymentGrace,
    billingOk,
    caps: {
      maxSeats: definition.maxSeats,
      maxCustomRoles: definition.maxCustomRoles,
      maxGroupChats: definition.maxGroupChats,
      storageBytes: definition.storageBytes,
    },
  };
}

/** Effective full-access seat allowance right now. */
export function effectiveSeatCap(ent: WorkspaceEntitlements): number {
  return inviteSeatCap(ent.plan, ent.seatQuantity, ent.caps.maxSeats);
}

export async function countPendingWorkspaceInvites(
  workspaceId: string,
): Promise<number> {
  return prisma.invite.count({
    where: {
      workspaceId,
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
  });
}

export async function assertCanAddMember(
  workspaceId: string,
  reservedCount?: number,
): Promise<
  | { ok: true; ent: WorkspaceEntitlements }
  | { ok: false; error: string; upgradeHint?: PlanId }
> {
  const ent = await getWorkspaceEntitlements(workspaceId);
  if (!ent.billingOk && isPaidPlan(ent.plan)) {
    return {
      ok: false,
      error:
        "Billing is past due. Update the payment method in Billing to invite people.",
    };
  }
  const occupied = reservedCount ?? ent.memberCount;
  const cap = effectiveSeatCap(ent);
  if (occupied >= cap) {
    if (ent.caps.maxSeats != null && occupied >= ent.caps.maxSeats) {
      return {
        ok: false,
        error:
          ent.plan === "FREE"
            ? FREE_PLAN_SEAT_CAP
            : `This plan allows up to ${ent.caps.maxSeats} seats. Upgrade the plan to add more people.`,
        upgradeHint:
          ent.plan === "FREE"
            ? "TEAM"
            : ent.plan === "TEAM"
              ? "BUSINESS"
              : "ENTERPRISE",
      };
    }
    if (ent.plan === "FREE" && ent.seatQuantity <= SEAT_FREE_INCLUDED) {
      return {
        ok: false,
        error: FREE_INCLUDED_SEAT_UPSELL,
        upgradeHint: "TEAM",
      };
    }
    // At the billed quantity, under the plan cap — caller may bump seats.
    return { ok: true, ent };
  }
  return { ok: true, ent };
}

export async function assertCanCreateCustomRole(workspaceId: string): Promise<
  | { ok: true }
  | { ok: false; error: string; upgradeHint?: PlanId }
> {
  const ent = await getWorkspaceEntitlements(workspaceId);
  const max = ent.caps.maxCustomRoles;
  if (max == null) return { ok: true };
  if (ent.customRoleCount >= max) {
    return {
      ok: false,
      error: `This workspace allows ${max} custom roles on ${ent.definition.name}. Upgrade for more.`,
      upgradeHint: ent.plan === "FREE" ? "TEAM" : "BUSINESS",
    };
  }
  return { ok: true };
}

export async function assertCanCreateGroupChat(workspaceId: string): Promise<
  | { ok: true }
  | { ok: false; error: string; upgradeHint?: PlanId }
> {
  const ent = await getWorkspaceEntitlements(workspaceId);
  const max = ent.caps.maxGroupChats;
  if (max == null) return { ok: true };
  if (ent.groupChatCount >= max) {
    return {
      ok: false,
      error:
        "Free workspaces include 1 group chat. Upgrade this workspace for unlimited group chats.",
      upgradeHint: "TEAM",
    };
  }
  return { ok: true };
}

/** One Free owned-workspace slot per account (slot reopens after upgrading that Free WS). */
export async function assertCanCreateFreeWorkspace(userId: string): Promise<
  | { ok: true }
  | { ok: false; error: string }
> {
  const freeOwned = await prisma.workspaceBilling.count({
    where: {
      plan: "FREE",
      workspace: { ownerId: userId, archivedAt: null },
    },
  });
  if (freeOwned >= 1) {
    return {
      ok: false,
      error:
        "You already have a Free workspace. Upgrade it to open another Free slot, or upgrade when creating a paid workspace.",
    };
  }
  return { ok: true };
}

export function hasFeature(
  ent: WorkspaceEntitlements,
  feature: keyof PlanDefinition["features"],
): boolean {
  if (!ent.billingOk && isPaidPlan(ent.plan)) return false;
  return ent.definition.features[feature];
}

export function toDbPlan(plan: PlanId): DbPlanId {
  return plan;
}
