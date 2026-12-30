"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { destroySession, requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  EMAIL_CODE_MAX_ATTEMPTS,
  activeLockRetryAfterSec,
  codeLockBlock,
  issueEmailVerification,
  registerEmailVerificationFailedAttempt,
} from "@/lib/email-verification";
import type { ActionResult } from "@/app/actions/auth";

/** Step 1: email a 6-digit code confirming account deletion. */
export async function requestAccountDeletionAction(
  _prev: ActionResult | null,
  _formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.email) {
    return {
      ok: false,
      error: "Add and verify an email on your account before deleting it.",
    };
  }
  if (user.deletedAt) {
    return { ok: false, error: "This account is already deleted." };
  }

  const issued = await issueEmailVerification({
    userId: user.id,
    email: user.email,
    username: user.username,
    forceResend: true,
  });
  if (!issued.ok) {
    return {
      ok: false,
      error: issued.error,
      retryAfterSec: issued.retryAfterSec,
    };
  }

  return {
    ok: true,
    needsEmailVerification: true,
    email: issued.email,
    emailed: !issued.mocked,
  };
}

/**
 * Step 2: verify code, soft-delete the user, unclaim tasks, strip social ties.
 * Chat history stays labeled via deletedUsername.
 */
export async function confirmAccountDeletionAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const code = String(formData.get("code") ?? "").trim();
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, error: "Enter the 6-digit code from your email." };
  }

  const pending = await prisma.emailVerification.findUnique({
    where: { userId: user.id },
  });
  if (!pending) {
    return { ok: false, error: "No deletion code is pending. Request a new one." };
  }
  if (pending.expiresAt < new Date()) {
    return { ok: false, error: "That code expired. Resend a new one." };
  }
  if (pending.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    await prisma.emailVerification.delete({ where: { id: pending.id } });
    return {
      ok: false,
      error: "Too many incorrect attempts. Request a new deletion code.",
    };
  }
  // Correct code always succeeds, even during a soft lock.
  if (pending.code !== code) {
    if (activeLockRetryAfterSec(pending.lockedUntil) && pending.lockedUntil) {
      return codeLockBlock(pending.lockedUntil);
    }
    const failed = await registerEmailVerificationFailedAttempt({
      id: pending.id,
      userId: user.id,
      email: pending.email,
      username: user.username,
      lockedUntil: pending.lockedUntil,
    });
    if (failed.lockBlock) return failed.lockBlock;
    return { ok: false, error: "That code doesn’t match. Try again." };
  }

  const workspaceIds = (
    await prisma.membership.findMany({
      where: { userId: user.id },
      select: { workspaceId: true },
    })
  ).map((row) => row.workspaceId);

  const claimedTasks = await prisma.task.findMany({
    where: {
      assigneeId: user.id,
      status: { in: ["CLAIMED", "OPEN", "IN_REVIEW"] },
      deletedAt: null,
    },
    select: { id: true },
  });

  // Invites that may still hold a seat are kept as scrubbed, unusable rows that
  // carry the release marker, so the scheduled run can finish after a failure.
  let releases: Array<{ id: string; workspaceId: string }> = [];
  await prisma.$transaction(async (tx) => {
    for (const task of claimedTasks) {
      await tx.task.update({
        where: { id: task.id },
        data: {
          assigneeId: null,
          status: "OPEN",
          claimedAt: null,
          lastUnclaimReason: "account deleted",
          lastUnclaimWorkNote: null,
          lastUnclaimedById: user.id,
        },
      });
      await tx.calendarEvent.deleteMany({ where: { taskId: task.id } });
    }

    await tx.friendship.deleteMany({
      where: {
        OR: [{ requesterId: user.id }, { addresseeId: user.id }],
      },
    });
    await tx.friendProfile.deleteMany({
      where: {
        OR: [{ ownerId: user.id }, { friendId: user.id }],
      },
    });
    await tx.birthdayShare.deleteMany({
      where: {
        OR: [{ ownerId: user.id }, { viewerId: user.id }],
      },
    });
    await tx.workspaceBirthdayRequest.deleteMany({
      where: { subjectId: user.id },
    });
    await tx.membership.deleteMany({ where: { userId: user.id } });
    await tx.webPushSubscription.deleteMany({ where: { userId: user.id } });
    const theirs = {
      OR: [
        { invitedById: user.id },
        { targetUsername: user.username },
        ...(user.email ? [{ targetEmail: user.email }] : []),
      ],
    };
    const bumped = await tx.seatBump.findMany({
      where: { compensatedAt: null, inviteId: { not: null } },
      select: { inviteId: true },
    });
    releases = await tx.invite.findMany({
      where: {
        AND: [
          theirs,
          {
            OR: [
              { status: "PENDING" },
              { seatReleasePendingAt: { not: null } },
              { id: { in: bumped.map((row) => row.inviteId as string) } },
            ],
          },
        ],
      },
      select: { id: true, workspaceId: true },
    });
    for (const invite of releases) {
      await tx.invite.update({
        where: { id: invite.id },
        data: {
          status: "EXPIRED",
          seatReleasePendingAt: new Date(),
          targetUsername: null,
          targetEmail: null,
          token: `released:${invite.id}`,
        },
      });
    }
    await tx.invite.deleteMany({
      where: { AND: [theirs, { id: { notIn: releases.map((row) => row.id) } }] },
    });
    await tx.notification.deleteMany({ where: { userId: user.id } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.emailVerification.deleteMany({ where: { userId: user.id } });
    await tx.personalCalendarEvent.deleteMany({ where: { userId: user.id } });
    await tx.calendarWorkspaceFilter.deleteMany({ where: { userId: user.id } });

    await tx.user.update({
      where: { id: user.id },
      data: {
        deletedAt: new Date(),
        deletedUsername: user.username,
        username: `deleted_${user.id}`,
        email: null,
        nickname: null,
        birthday: null,
        passwordHash: `deleted:${user.id}`,
        avatarKey: null,
        avatarStatus: "none",
        avatarReviewedAt: null,
        avatarReviewNote: null,
      },
    });
  });

  const { releaseInviteSeat } = await import("@/lib/invite-expiry");
  for (const invite of releases) {
    try {
      await releaseInviteSeat(invite.id, invite.workspaceId);
    } catch (error) {
      // The account is gone either way. The scheduled run retries the release.
      console.error("[account:delete] seat release", invite.id, error);
    }
  }

  const { syncWorkspaceGroupMembers } = await import("@/lib/workspace-group-chats");
  for (const workspaceId of workspaceIds) {
    await syncWorkspaceGroupMembers(workspaceId);
  }

  await destroySession();
  revalidatePath("/", "layout");
  redirect("/");
}
