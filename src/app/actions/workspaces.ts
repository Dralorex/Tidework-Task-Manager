"use server";

import { compActive } from "@/lib/billing-quote";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { nanoid } from "nanoid";
import {
  archiveUpdateData,
  parseArchiveForm,
  unarchiveUpdateData,
} from "@/lib/archive";
import { requireUser } from "@/lib/auth";
import { pushAlertInboxForUsers } from "@/lib/ably-server";
import { handleBirthdayOnWorkspaceJoin } from "@/lib/birthday";
import { prisma } from "@/lib/db";
import { markWorkspaceActivity } from "@/lib/workspace-activity";

import {
  INTERFACE_FEATURE_KEYS,
  parseWorkspaceInterfaceDefaults,
  serializeWorkspaceInterfaceDefaults,
  type InterfaceFeatureKey,
} from "@/lib/interface-prefs";
import { canManagePeople, isOwnerOnlyAction, requireMembership } from "@/lib/permissions";
import { defaultMustSendApproval } from "@/lib/task-complete";
import { isValidEmail, normalizeUsername, personLabel } from "@/lib/utils";
import type { Role } from "@/generated/prisma/client";
import type { ActionResult } from "@/app/actions/auth";
import {
  assertCanAddMember,
  assertCanCreateFreeWorkspace,
  countOrgPendingInvites,
  getWorkspaceEntitlements,
  resolveBillingWorkspaceId,
} from "@/lib/entitlements";
import { recountSeatsAfterMembershipChange } from "@/lib/seat-recount";
import { isPaidPlan, SEAT_FREE_INCLUDED } from "@/lib/plans";

function touched(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
  void markWorkspaceActivity(workspaceId);
}


export async function createWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Give your workspace a name." };

  const freeSlot = await assertCanCreateFreeWorkspace(user.id);
  if (!freeSlot.ok) return { ok: false, error: freeSlot.error };

  const existingCount = await prisma.membership.count({
    where: { userId: user.id },
  });
  const isFirstWorkspace = existingCount === 0;

  const workspace = await prisma.workspace.create({
    data: {
      name,
      ownerId: user.id,
      memberships: {
        create: { userId: user.id, role: "OWNER" },
      },
      billing: {
        create: {
          plan: "FREE",
          status: "ACTIVE",
          seatQuantity: 5,
        },
      },
    },
  });

  redirect(
    isFirstWorkspace
      ? `/app/w/${workspace.id}?setup=1`
      : `/app/w/${workspace.id}`,
  );
}

export async function inviteMemberAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can invite people." };
  }

  const inviteWorkspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (inviteWorkspace.archivedAt) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to invite people.",
    };
  }

  const target = String(formData.get("target") ?? "").trim();
  const role = String(formData.get("role") ?? "MEMBER") as Role;
  if (!["ADMIN", "EDITOR", "MEMBER"].includes(role)) {
    return { ok: false, error: "Pick a valid role." };
  }
  const linkInvite = !target;
  const isEmail = Boolean(target) && target.includes("@");
  if (isEmail && !isValidEmail(target)) {
    return { ok: false, error: "That email doesn’t look valid." };
  }

  const targetUsername = !target || isEmail ? null : normalizeUsername(target);
  const targetEmail = isEmail ? target.toLowerCase() : null;

  const invitee = linkInvite
    ? null
    : await prisma.user.findFirst({
        where: targetUsername
          ? { username: targetUsername, deletedAt: null }
          : { email: targetEmail ?? undefined, deletedAt: null },
      });

  if (invitee) {
    const alreadyMember = await prisma.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: invitee.id },
      },
    });
    if (alreadyMember) {
      return {
        ok: false,
        error: `${personLabel(invitee)} is already in this workspace.`,
      };
    }
  }

  const pendingExists = linkInvite
    ? null
    : await prisma.invite.findFirst({
        where: {
          workspaceId,
          status: "PENDING",
          expiresAt: { gt: new Date() },
          OR: [
            ...(targetUsername ? [{ targetUsername }] : []),
            ...(targetEmail ? [{ targetEmail }] : []),
          ],
        },
      });
  if (pendingExists) {
    return { ok: false, error: "An invite is already pending for that person." };
  }

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });

  let invite;
  try {
    const { billingWorkspaceId } = await resolveBillingWorkspaceId(workspaceId);
    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${billingWorkspaceId} FOR UPDATE`;
      await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
      if (billingWorkspaceId !== workspaceId) {
        await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
      }
      const pendingDuplicate = linkInvite
        ? null
        : await tx.invite.findFirst({
            where: {
              workspaceId,
              status: "PENDING",
              expiresAt: { gt: new Date() },
              OR: [
                ...(targetUsername ? [{ targetUsername }] : []),
                ...(targetEmail ? [{ targetEmail }] : []),
                ...(invitee?.username ? [{ targetUsername: invitee.username }] : []),
                ...(invitee?.email ? [{ targetEmail: invitee.email }] : []),
              ],
            },
          });
      if (pendingDuplicate) {
        throw new Error("An invite is already pending for that person.");
      }
      const pendingInviteCount = await countOrgPendingInvites(workspaceId, tx);
      const entitlements = await getWorkspaceEntitlements(workspaceId, tx);
      const reservedCount = entitlements.memberCount + pendingInviteCount;
      const { organizationId } = await resolveBillingWorkspaceId(workspaceId, tx);
      const alreadySeated = invitee
        ? Boolean(
            await tx.membership.findFirst({
              where: {
                userId: invitee.id,
                workspace: organizationId
                  ? {
                      organizationId,
                      pendingDeleteAt: null,
                    }
                  : { id: workspaceId },
              },
              select: { id: true },
            }),
          )
        : false;
      const orgWorkspaceIds = organizationId
        ? (
            await tx.workspace.findMany({
              where: { organizationId, pendingDeleteAt: null },
              select: { id: true },
            })
          ).map((row) => row.id)
        : [workspaceId];
      const alreadyPending = Boolean(
        await tx.invite.findFirst({
          where: {
            workspaceId: { in: orgWorkspaceIds },
            status: "PENDING",
            expiresAt: { gt: new Date() },
            OR: [
              ...(targetUsername ? [{ targetUsername }] : []),
              ...(targetEmail ? [{ targetEmail }] : []),
              ...(invitee?.username ? [{ targetUsername: invitee.username }] : []),
              ...(invitee?.email ? [{ targetEmail: invitee.email }] : []),
            ],
          },
          select: { id: true },
        }),
      );
      const alreadyMemberHere = invitee
        ? Boolean(
            await tx.membership.findUnique({
              where: {
                workspaceId_userId: { workspaceId, userId: invitee.id },
              },
              select: { id: true },
            }),
          )
        : false;
      const alreadyReserved =
        linkInvite || alreadySeated || alreadyPending || alreadyMemberHere;
      let seatGate = await assertCanAddMember(
        workspaceId,
        alreadyReserved ? Math.max(0, reservedCount - 1) : reservedCount,
        tx,
      );
      if (!seatGate.ok) {
        if (!linkInvite) throw new Error(seatGate.error);
        seatGate = {
          ok: true,
          ent: await getWorkspaceEntitlements(workspaceId, tx),
        };
      }
      const token = nanoid(32);
      const row = await tx.invite.create({
        data: {
          workspaceId,
          invitedById: user.id,
          targetUsername,
          targetEmail,
          role,
          token,
          expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 14),
        },
      });
      const reservedAfterCreate = alreadyReserved ? reservedCount : reservedCount + 1;
      const seatsBeforeBump = seatGate.ent.seatQuantity;
      let bumpedBy = 0;
      let seatsAfterBump = seatsBeforeBump;
      const billing = await tx.workspaceBilling.findUnique({
        where: { workspaceId: billingWorkspaceId },
        select: {
          seatQuantity: true,
          compAllPlans: true,
          discountEndsAt: true,
          stripeSubscriptionId: true,
        },
      });
      if (
        !alreadyReserved &&
        billing &&
        (isPaidPlan(seatGate.ent.plan) ||
          seatsBeforeBump > SEAT_FREE_INCLUDED) &&
        reservedCount >= seatsBeforeBump
      ) {
        seatsAfterBump = Math.max(reservedAfterCreate, billing.seatQuantity);
        bumpedBy = seatsAfterBump - billing.seatQuantity;
        if (bumpedBy > 0) {
          await tx.workspaceBilling.update({
            where: { workspaceId: billingWorkspaceId },
            data: { seatQuantity: seatsAfterBump },
          });
          await tx.seatBump.create({
            data: {
              workspaceId: billingWorkspaceId,
              inviteId: row.id,
              amount: bumpedBy,
            },
          });
        }
      }
      return {
        row,
        reservedAfterCreate,
        seatsBeforeBump,
        bumpedBy,
        seatsAfterBump,
        entitlements: seatGate.ent,
        needsStripeSync: Boolean(
          billing && !compActive(billing) && billing.stripeSubscriptionId,
        ),
      };
    });
    invite = created.row;
    if (created.bumpedBy > 0 || created.needsStripeSync) {
      try {
        await recountSeatsAfterMembershipChange(billingWorkspaceId);
        if (created.needsStripeSync) {
          const { reconcileSubscriptionSeatsToDb } = await import(
            "@/lib/billing-sync"
          );
          await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
        }
      } catch (err) {
        const removed = await prisma.invite.deleteMany({
          where: { id: invite.id, status: "PENDING" },
        });
        if (removed.count === 0) {
          const message =
            err instanceof Error ? err.message : "Could not add a billed seat.";
          return { ok: false, error: message };
        }
        if (created.bumpedBy > 0) {
          try {
            const { compensateInviteBump } = await import(
              "@/lib/billing-sync"
            );
            await compensateInviteBump(invite.id, { required: true });
          } catch (stripeErr) {
            const { enqueueSeatSyncRetry } = await import("@/lib/billing-sync");
            await enqueueSeatSyncRetry(billingWorkspaceId, stripeErr);
            const message =
              stripeErr instanceof Error
                ? stripeErr.message
                : "Could not restore billed seats after a failed invite.";
            console.error("Invite seat bump compensation failed.", stripeErr);
            return { ok: false, error: message };
          }
        }
        const message =
          err instanceof Error ? err.message : "Could not add a billed seat.";
        console.error("Invite seat bump failed; invite rolled back.", err);
        return {
          ok: false,
          error: `${message} Update billing or upgrade the plan, then try again.`,
        };
      }
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Could not create that invite.";
    return { ok: false, error: message };
  }

  if (invitee) {
    const inviteBody = `${personLabel(user)} invited you to “${workspace.name}” as ${role.toLowerCase()}.`;
    await prisma.notification.create({
      data: {
        userId: invitee.id,
        type: "WORKSPACE_INVITE",
        title: "Workspace invite",
        body: inviteBody,
        meta: JSON.stringify({
          inviteId: invite.id,
          token: invite.token,
          workspaceId,
        }),
      },
    });
    await pushAlertInboxForUsers([invitee.id], {
      title: "Workspace invite",
      body: inviteBody,
      url: "/app/notifications",
      tag: `invite-${invite.id}`,
    });
  }

  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function acceptInviteAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const token = String(formData.get("token") ?? "");
  const invite = await prisma.invite.findUnique({ where: { token } });
  if (!invite || invite.expiresAt < new Date()) {
    return { ok: false, error: "Invite is invalid or expired." };
  }

  const openLink = !invite.targetUsername && !invite.targetEmail;
  const matchesUsername =
    invite.targetUsername && invite.targetUsername === user.username;
  const matchesEmail =
    invite.targetEmail && user.email && invite.targetEmail === user.email;
  if (!openLink && !matchesUsername && !matchesEmail) {
    return { ok: false, error: "This invite isn’t for your account." };
  }

  if (invite.status === "ACCEPTED") {
    const already = await prisma.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId: invite.workspaceId, userId: user.id },
      },
      select: { id: true },
    });
    if (!already) {
      return { ok: false, error: "Invite is invalid or expired." };
    }
    const { billingWorkspaceId: retryBillingId } =
      await resolveBillingWorkspaceId(invite.workspaceId);
    const retryBilling = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: retryBillingId },
      select: { compAllPlans: true, discountEndsAt: true, stripeSubscriptionId: true },
    });
    if (
      retryBilling &&
      !compActive(retryBilling) &&
      retryBilling.stripeSubscriptionId
    ) {
      try {
        const { reconcileSubscriptionSeatsToDb, retryPendingSeatSyncs } =
          await import("@/lib/billing-sync");
        await reconcileSubscriptionSeatsToDb(retryBillingId);
        await retryPendingSeatSyncs();
      } catch (err) {
        const { enqueueSeatSyncRetry } = await import("@/lib/billing-sync");
        await enqueueSeatSyncRetry(retryBillingId, err);
        const message =
          err instanceof Error ? err.message : "Could not accept that invite.";
        return { ok: false, error: message };
      }
    }
    redirect(`/app/w/${invite.workspaceId}`);
  }
  if (invite.status !== "PENDING") {
    return { ok: false, error: "Invite is invalid or expired." };
  }

  const { billingWorkspaceId } = await resolveBillingWorkspaceId(
    invite.workspaceId,
  );
  let bumpedBy = 0;
  let queued: { id: string; updatedAt: Date } | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${billingWorkspaceId} FOR UPDATE`;
      await tx.$executeRaw`SELECT id FROM "WorkspaceBilling" WHERE "workspaceId" = ${billingWorkspaceId} FOR UPDATE`;
      const pending = await tx.invite.findUnique({ where: { id: invite.id } });
      if (!pending || pending.status !== "PENDING") {
        throw new Error("Invite is invalid or expired.");
      }
      const existingMembership = await tx.membership.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: invite.workspaceId,
            userId: user.id,
          },
        },
        select: { id: true, role: true },
      });
      const orgMembership = await tx.membership.findFirst({
        where: {
          userId: user.id,
          workspace: {
            organizationId: (
              await tx.workspace.findUnique({
                where: { id: invite.workspaceId },
                select: { organizationId: true },
              })
            )?.organizationId ?? "__none__",
            pendingDeleteAt: null,
          },
        },
        select: { id: true },
      });
      const alreadySeated = Boolean(existingMembership || orgMembership);
      if (!alreadySeated) {
        const seatGate = await assertCanAddMember(invite.workspaceId, undefined, tx);
        if (!seatGate.ok) throw new Error(seatGate.error);
        if (
          (isPaidPlan(seatGate.ent.plan) ||
            seatGate.ent.seatQuantity > SEAT_FREE_INCLUDED) &&
          seatGate.ent.memberCount >= seatGate.ent.seatQuantity
        ) {
          const billing = await tx.workspaceBilling.findUnique({
            where: { workspaceId: billingWorkspaceId },
            select: { seatQuantity: true },
          });
          if (!billing) throw new Error("Workspace billing is missing.");
          const nextSeats = Math.max(
            seatGate.ent.memberCount + 1,
            billing.seatQuantity,
          );
          bumpedBy = nextSeats - billing.seatQuantity;
          if (bumpedBy > 0) {
            await tx.workspaceBilling.update({
              where: { workspaceId: billingWorkspaceId },
              data: { seatQuantity: nextSeats },
            });
            await tx.seatBump.create({
              data: {
                workspaceId: billingWorkspaceId,
                inviteId: invite.id,
                amount: bumpedBy,
              },
            });
          }
        }
      }
      if (!existingMembership) {
        await tx.membership.create({
          data: {
            workspaceId: invite.workspaceId,
            userId: user.id,
            role: invite.role,
            mustSendApproval: defaultMustSendApproval(invite.role),
          },
        });
      } else if (
        existingMembership.role !== "OWNER" &&
        ((invite.role === "ADMIN" && existingMembership.role !== "ADMIN") ||
          (invite.role === "EDITOR" && existingMembership.role === "MEMBER"))
      ) {
        await tx.membership.update({
          where: { id: existingMembership.id },
          data: {
            role: invite.role,
            mustSendApproval: defaultMustSendApproval(invite.role),
          },
        });
      }
      await tx.invite.update({
        where: { id: invite.id },
        data: { status: "ACCEPTED" },
      });
      // Queued with the acceptance, so a failed Stripe call cannot drop the charge.
      if (bumpedBy > 0) {
        const paid = await tx.workspaceBilling.findUnique({
          where: { workspaceId: billingWorkspaceId },
          select: { compAllPlans: true, discountEndsAt: true, stripeSubscriptionId: true },
        });
        if (paid?.stripeSubscriptionId && !compActive(paid)) {
          queued = await tx.seatSyncOutbox.upsert({
            where: { workspaceId: billingWorkspaceId },
            create: { workspaceId: billingWorkspaceId },
            update: { attempts: 0, lastError: null },
          });
        }
      }
      // The reservation is now a member, so its seat is no longer releasable.
      await tx.seatBump.updateMany({
        where: { inviteId: invite.id, compensatedAt: null },
        data: { compensatedAt: new Date() },
      });
      await tx.notification.updateMany({
        where: {
          userId: user.id,
          type: "WORKSPACE_INVITE",
          read: false,
          meta: { contains: invite.token },
        },
        data: { read: true },
      });
    });
    const billing = await prisma.workspaceBilling.findUnique({
      where: { workspaceId: billingWorkspaceId },
      select: { compAllPlans: true, discountEndsAt: true, stripeSubscriptionId: true },
    });
    if (billing && !compActive(billing)) {
      const { reconcileSubscriptionSeatsToDb } = await import("@/lib/billing-sync");
      try {
        if (billing.stripeSubscriptionId) {
          await reconcileSubscriptionSeatsToDb(billingWorkspaceId);
          const sent = queued as { id: string; updatedAt: Date } | null;
          if (sent) {
            await prisma.seatSyncOutbox.deleteMany({
              where: { id: sent.id, updatedAt: sent.updatedAt },
            });
          }
        }
      } catch (syncErr) {
        const { enqueueSeatSyncRetry } = await import("@/lib/billing-sync");
        await enqueueSeatSyncRetry(billingWorkspaceId, syncErr);
        throw syncErr;
      }
    }
  } catch (err) {
    const accepted = await prisma.invite.findUnique({
      where: { id: invite.id },
      select: { status: true },
    });
    if (bumpedBy > 0 && accepted?.status !== "ACCEPTED") {
      try {
        const { compensateInviteBump } = await import("@/lib/billing-sync");
        await compensateInviteBump(invite.id, { required: true });
      } catch (compErr) {
        const { enqueueSeatSyncRetry } = await import("@/lib/billing-sync");
        await enqueueSeatSyncRetry(billingWorkspaceId, compErr);
      }
    }
    const message =
      err instanceof Error ? err.message : "Could not accept that invite.";
    return { ok: false, error: message };
  }

  await handleBirthdayOnWorkspaceJoin(user.id, invite.workspaceId);
  const { syncWorkspaceGroupMembers } = await import("@/lib/workspace-group-chats");
  await syncWorkspaceGroupMembers(invite.workspaceId);

  revalidatePath("/app", "layout");
  revalidatePath("/app/notifications");
  redirect(`/app/w/${invite.workspaceId}`);
}

export async function declineInviteAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const token = String(formData.get("token") ?? "");
  const invite = await prisma.invite.findUnique({ where: { token } });
  if (!invite || invite.status !== "PENDING" || invite.expiresAt < new Date()) {
    return { ok: false, error: "Invite is invalid or expired." };
  }

  const openLink = !invite.targetUsername && !invite.targetEmail;
  const matchesUsername =
    invite.targetUsername && invite.targetUsername === user.username;
  const matchesEmail =
    invite.targetEmail && user.email && invite.targetEmail === user.email;
  if (!openLink && !matchesUsername && !matchesEmail) {
    return { ok: false, error: "This invite isn’t for your account." };
  }
  if (openLink) {
    const invited = await prisma.notification.findFirst({
      where: {
        userId: user.id,
        type: "WORKSPACE_INVITE",
        meta: { contains: invite.token },
      },
      select: { id: true },
    });
    if (!invited && invite.invitedById !== user.id) {
      return { ok: false, error: "This invite isn’t for your account." };
    }
  }

  const declined = await prisma.invite.updateMany({
    where: { id: invite.id, status: "PENDING" },
    // The release intent lands with the decline, so a later failure is retried.
    data: { status: "DECLINED", seatReleasePendingAt: new Date() },
  });
  if (declined.count !== 1) {
    return { ok: false, error: "Invite is invalid or expired." };
  }
  await prisma.$transaction([
    prisma.notification.updateMany({
      where: {
        userId: user.id,
        type: "WORKSPACE_INVITE",
        meta: { contains: invite.token },
      },
      data: { read: true },
    }),
  ]);
  const { releaseInviteSeat } = await import("@/lib/invite-expiry");
  try {
    await releaseInviteSeat(invite.id, invite.workspaceId);
  } catch (error) {
    // The decline stands. The scheduled run retries the release.
    console.error("[invite:decline]", invite.id, error);
  }

  revalidatePath("/app", "layout");
  revalidatePath("/app/notifications");
  return { ok: true };
}

export async function renameWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Workspace needs a name." };

  const membership = await requireMembership(workspaceId, user.id);
  if (!isOwnerOnlyAction(membership.role)) {
    return { ok: false, error: "Only the owner can rename this workspace." };
  }

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { name },
  });

  revalidatePath("/app");
  touched(workspaceId);
  return { ok: true };
}

export async function deleteWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!isOwnerOnlyAction(membership.role)) {
    return { ok: false, error: "Only the owner can delete this workspace." };
  }

  await prisma.workspace.delete({ where: { id: workspaceId } });
  revalidatePath("/app");
  return { ok: true, resetUrl: "/app" };
}

export async function leaveWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (isOwnerOnlyAction(membership.role)) {
    return {
      ok: false,
      error: "Owners can’t leave — transfer ownership or delete the workspace.",
    };
  }

  await prisma.membership.delete({ where: { id: membership.id } });
  const { syncWorkspaceGroupMembers } = await import("@/lib/workspace-group-chats");
  await syncWorkspaceGroupMembers(workspaceId);
  revalidatePath("/app");
  revalidatePath("/app/chat");
  touched(workspaceId);
  return { ok: true, resetUrl: "/app" };
}

export async function updateMemberRoleAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const memberUserId = String(formData.get("memberUserId") ?? "");
  const role = String(formData.get("role") ?? "") as Role;

  const membership = await requireMembership(workspaceId, user.id);
  if (!isOwnerOnlyAction(membership.role)) {
    return { ok: false, error: "Only the owner can change member roles." };
  }
  if (!["ADMIN", "EDITOR", "MEMBER"].includes(role)) {
    return { ok: false, error: "Pick a valid role." };
  }
  if (memberUserId === user.id) {
    return { ok: false, error: "You can’t change your own owner role here." };
  }

  const target = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: memberUserId } },
  });
  if (!target) return { ok: false, error: "Member not found." };
  if (target.role === "OWNER") {
    return { ok: false, error: "Can’t change the owner’s role." };
  }

  await prisma.membership.update({
    where: { id: target.id },
    data: { role },
  });

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true },
  });

  const roleBody = `You’re now ${role.toLowerCase()} in “${workspace?.name ?? "a workspace"}”.`;
  await prisma.notification.create({
    data: {
      userId: memberUserId,
      type: "ROLE_CHANGED",
      title: "Role updated",
      body: roleBody,
      meta: JSON.stringify({ workspaceId, role }),
    },
  });

  await pushAlertInboxForUsers([memberUserId], {
    title: "Role updated",
    body: roleBody,
    url: `/app/w/${workspaceId}`,
    tag: `role-${workspaceId}`,
  });

  revalidatePath("/app");
  touched(workspaceId);
  revalidatePath("/app/notifications");
  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function kickMemberAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const memberUserId = String(formData.get("memberUserId") ?? "");

  const membership = await requireMembership(workspaceId, user.id);
  if (!isOwnerOnlyAction(membership.role) && !canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can remove members." };
  }
  if (memberUserId === user.id) {
    return { ok: false, error: "You can’t remove yourself — leave instead." };
  }

  const target = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: memberUserId } },
  });
  if (!target) return { ok: false, error: "Member not found." };
  if (target.role === "OWNER") {
    return { ok: false, error: "Can’t remove the workspace owner." };
  }
  if (membership.role === "ADMIN" && target.role === "ADMIN") {
    return { ok: false, error: "Admins can’t remove other admins." };
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
    await tx.membership.delete({ where: { id: target.id } });
  });
  const { syncWorkspaceGroupMembers } = await import("@/lib/workspace-group-chats");
  await syncWorkspaceGroupMembers(workspaceId);
  revalidatePath("/app");
  revalidatePath("/app/chat");
  touched(workspaceId);
  return { ok: true };
}

/** Owner chooses which reviewers still have to send claimed work for approval. */
export async function updateApprovalRequiredAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!isOwnerOnlyAction(membership.role)) {
    return { ok: false, error: "Only the owner can choose who sends work for approval." };
  }

  const requiredIds = new Set(
    formData
      .getAll("mustSendApproval")
      .map((value) => String(value).trim())
      .filter(Boolean),
  );
  const listedIds = formData
    .getAll("memberId")
    .map((value) => String(value).trim())
    .filter(Boolean);
  const listedMembershipIds = formData
    .getAll("membershipId")
    .map((value) => String(value).trim());
  const expectedMembership = new Map<string, string>();
  listedIds.forEach((userId, index) => {
    const membershipId = listedMembershipIds[index];
    if (membershipId) expectedMembership.set(userId, membershipId);
  });

  if (listedIds.length === 0) {
    return {
      ok: false,
      error: "Those approval settings are out of date. Reload and try again.",
    };
  }
  if (new Set(listedIds).size !== listedIds.length) {
    return {
      ok: false,
      error: "Those approval settings are out of date. Reload and try again.",
    };
  }
  const expectedApproval = formData
    .getAll("expectedMustSendApproval")
    .map((value) => String(value).trim());

  const saved = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
    const members = await tx.membership.findMany({
      where: { workspaceId, userId: { in: listedIds } },
      select: { id: true, userId: true, role: true, mustSendApproval: true },
    });
    if (members.length !== listedIds.length) return false;
    const stale = members.some((member, index) => {
      const expected = expectedMembership.get(member.userId);
      const expectedFlag = expectedApproval[listedIds.indexOf(member.userId)];
      return (
        Boolean(expected && expected !== member.id) ||
        (expectedFlag != null &&
          expectedFlag !== "" &&
          (expectedFlag === "1") !== member.mustSendApproval)
      );
    });
    if (stale || expectedMembership.size !== listedIds.length) return false;
    for (const member of members) {
      await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${member.id} FOR UPDATE`;
      const locked = await tx.membership.findUnique({
        where: { id: member.id },
        select: { id: true, mustSendApproval: true },
      });
      if (!locked || locked.id !== expectedMembership.get(member.userId)) {
        return false;
      }
      await tx.membership.update({
        where: { id: member.id },
        data: { mustSendApproval: requiredIds.has(member.userId) },
      });
    }
    return true;
  });
  if (!saved) {
    return {
      ok: false,
      error: "Those approval settings are out of date. Reload and try again.",
    };
  }

  touched(workspaceId);
  return { ok: true };
}

export async function updateUrgencyChipPrefsAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can change urgency chips." };
  }

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: {
      showUrgencyBase: String(formData.get("showUrgencyBase") ?? "0") === "1",
      showUrgencyDate: String(formData.get("showUrgencyDate") ?? "0") === "1",
      showUrgencyTotal: String(formData.get("showUrgencyTotal") ?? "0") === "1",
    },
  });

  touched(workspaceId);
  return { ok: true };
}

export async function archiveWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can archive workspaces." };
  }

  const parsed = parseArchiveForm(formData);
  if (parsed.error) return { ok: false, error: parsed.error };

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (workspace.archivedAt) {
    return { ok: false, error: "This workspace is already archived." };
  }

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: archiveUpdateData({
      userId: user.id,
      visibility: parsed.visibility,
      roles: parsed.roles,
      memberIds: parsed.memberIds,
    }),
  });

  revalidatePath("/app");
  touched(workspaceId);
  revalidatePath("/app", "layout");
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function unarchiveWorkspaceAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can restore workspaces." };
  }

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: unarchiveUpdateData(),
  });

  revalidatePath("/app");
  touched(workspaceId);
  revalidatePath("/app", "layout");
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function updateWorkspaceInterfaceApplyAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return {
      ok: false,
      error: "Only owners and admins can change interface defaults.",
    };
  }

  const apply = String(formData.get("apply") ?? "0") === "1";
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { interfaceApplyToMembers: apply },
  });

  touched(workspaceId);
  return { ok: true };
}

export async function updateWorkspaceInterfaceDefaultAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return {
      ok: false,
      error: "Only owners and admins can change interface defaults.",
    };
  }

  const feature = String(formData.get("feature") ?? "");
  const enabled = String(formData.get("enabled") ?? "0") === "1";
  if (!(INTERFACE_FEATURE_KEYS as readonly string[]).includes(feature)) {
    return { ok: false, error: "Unknown interface feature." };
  }

  const current = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { interfaceDefaultsJson: true },
  });
  const defaults = parseWorkspaceInterfaceDefaults(current.interfaceDefaultsJson);
  defaults[feature as InterfaceFeatureKey] = enabled;

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: {
      interfaceDefaultsJson: serializeWorkspaceInterfaceDefaults(defaults),
    },
  });

  touched(workspaceId);
  return { ok: true };
}
