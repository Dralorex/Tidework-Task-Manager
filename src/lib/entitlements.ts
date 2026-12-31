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

type EntitlementClient = Pick<
  typeof prisma,
  "workspace" | "workspaceBilling" | "membership" | "workspaceRole" | "chatGroup" | "invite" | "user"
>;

async function ensureBillingRow(
  workspaceId: string,
  client: EntitlementClient = prisma,
) {
  const existing = await client.workspaceBilling.findUnique({
    where: { workspaceId },
  });
  if (existing) return existing;
  try {
    return await client.workspaceBilling.create({
      data: {
        workspaceId,
        plan: "FREE",
        status: "ACTIVE",
        seatQuantity: SEAT_FREE_INCLUDED,
      },
    });
  } catch {
    const created = await client.workspaceBilling.findUnique({
      where: { workspaceId },
    });
    if (!created) throw new Error("Workspace billing is missing.");
    return created;
  }
}

export async function resolveBillingWorkspaceId(
  workspaceId: string,
  client: Pick<typeof prisma, "workspace"> = prisma,
) {
  const workspace = await client.workspace.findUnique({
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
  client: EntitlementClient = prisma,
) {
  const { organizationId } = await resolveBillingWorkspaceId(workspaceId, client);
  const pendingWhere = {
    status: "PENDING" as const,
    expiresAt: { gt: new Date() },
  };
  const workspaceIds = organizationId
    ? (
        await client.workspace.findMany({
          where: { organizationId, pendingDeleteAt: null },
          select: { id: true },
        })
      ).map((row) => row.id)
    : [workspaceId];
  const [invites, members] = await Promise.all([
    client.invite.findMany({
      where: { workspaceId: { in: workspaceIds }, ...pendingWhere },
      select: { targetUsername: true, targetEmail: true },
    }),
    client.membership.findMany({
      where: { workspaceId: { in: workspaceIds } },
      select: { user: { select: { username: true, email: true } } },
    }),
  ]);
  const targets = await distinctInviteTargets(invites, client);
  const memberKeys = await distinctInviteTargets(
    members.map((member) => ({
      targetUsername: member.user.username,
      targetEmail: member.user.email,
    })),
    client,
  );
  let extra = 0;
  for (const key of targets) {
    if (!memberKeys.has(key)) extra += 1;
  }
  return extra;
}

async function distinctInviteTargets(
  invites: Array<{ targetUsername: string | null; targetEmail: string | null }>,
  client: EntitlementClient,
) {
  const usernames = [
    ...new Set(
      invites
        .map((invite) => invite.targetUsername?.trim().toLowerCase())
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const emails = [
    ...new Set(
      invites
        .map((invite) => invite.targetEmail?.trim().toLowerCase())
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const users =
    usernames.length + emails.length === 0
      ? []
      : await client.user.findMany({
          where: {
            OR: [
              ...(usernames.length > 0
                ? [{ username: { in: usernames, mode: "insensitive" as const } }]
                : []),
              ...(emails.length > 0
                ? [{ email: { in: emails, mode: "insensitive" as const } }]
                : []),
            ],
          },
          select: { id: true, username: true, email: true },
        });
  const byUsername = new Map(
    users.map((user) => [user.username.toLowerCase(), user.id] as const),
  );
  const byEmail = new Map(
    users
      .filter((user) => user.email)
      .map((user) => [user.email!.toLowerCase(), user.id] as const),
  );
  const keys = new Set<string>();
  for (const invite of invites) {
    const username = invite.targetUsername?.trim().toLowerCase() ?? "";
    const email = invite.targetEmail?.trim().toLowerCase() ?? "";
    const userId =
      (username && byUsername.get(username)) ||
      (email && byEmail.get(email)) ||
      null;
    if (userId) keys.add(`id:${userId}`);
    else if (username) keys.add(`u:${username}`);
    else if (email) keys.add(`e:${email}`);
  }
  return keys;
}

export async function getWorkspaceEntitlements(
  workspaceId: string,
  client: EntitlementClient = prisma,
): Promise<WorkspaceEntitlements> {
  const { billingWorkspaceId, organizationId } =
    await resolveBillingWorkspaceId(workspaceId, client);
  const workspace = organizationId ? { organizationId } : null;
  const billing = await ensureBillingRow(billingWorkspaceId, client);
  const [memberCount, customRoleCount, groupChatCount] = await Promise.all([
    workspace?.organizationId
      ? client.membership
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
      : client.membership.count({ where: { workspaceId } }),
    client.workspaceRole.count({ where: { workspaceId } }),
    client.chatGroup.count({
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
  client: EntitlementClient = prisma,
): Promise<
  | { ok: true; ent: WorkspaceEntitlements }
  | { ok: false; error: string; upgradeHint?: PlanId }
> {
  const ent = await getWorkspaceEntitlements(workspaceId, client);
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
