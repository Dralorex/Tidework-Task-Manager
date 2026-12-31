import "server-only";
import { prisma } from "@/lib/db";
import {
  buildWeeklyDigest,
  digestIsEmpty,
  weeklyDigestEmail,
} from "@/lib/weekly-digest";
import { sendEmail } from "@/lib/mail";

/** Delete expired chat, finished workspace deletes, and completed tasks past the undo window. */
export async function runRetentionPurgeStub() {
  const { purgeExpiredChatMessages } = await import("@/lib/chat-retention");
  const { purgeExpiredWorkspaceDeletes } = await import(
    "@/lib/enterprise-workspaces"
  );
  const messages = await purgeExpiredChatMessages();
  const workspaces = await purgeExpiredWorkspaceDeletes();
  const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const tasks = await prisma.task.deleteMany({
    where: { deletedAt: { lte: cutoff } },
  });
  return {
    processed: messages + workspaces + tasks.count,
    detail: `messages=${messages}; workspaces=${workspaces}; tasks=${tasks.count}`,
  };
}

/** Drop seats and plans that reached the next payment date. */
export async function runSeatRenewalStub() {
  const { applyDueBillingChanges, scheduleAutoCloseSeats, retryPendingSeatSyncs } =
    await import("@/lib/billing-sync");
  const { expireEndedDiscounts } = await import("@/lib/promo-codes");
  const { expirePendingInvites } = await import("@/lib/invite-expiry");
  const expiredInvites = await expirePendingInvites();
  const scheduled = await scheduleAutoCloseSeats();
  const retried = await retryPendingSeatSyncs();
  const processed = await applyDueBillingChanges();
  const { sendRenewalReminders } = await import("@/lib/renewal-mail");
  const discountsEnded = await expireEndedDiscounts();
  const renewalReminders = await sendRenewalReminders();
  return {
    processed,
    detail: `applied=${processed}; retried=${retried}; autoCloseScheduled=${scheduled}; expiredInvites=${expiredInvites}; discountsEnded=${discountsEnded}; renewalReminders=${renewalReminders}`,
  };
}

/**
 * Dunning sweep — Phase 1 emails on invoice.payment_failed webhook.
 * Cron lists workspaces still in grace / past_due for ops visibility.
 */
export async function runDunningStub() {
  const pastDue = await prisma.workspaceBilling.count({
    where: { status: "PAST_DUE" },
  });
  const inGrace = await prisma.workspaceBilling.count({
    where: {
      status: "PAST_DUE",
      paymentGraceUntil: { gt: new Date() },
    },
  });
  return {
    processed: pastDue,
    detail: `pastDue=${pastDue} inGrace=${inGrace}; emails sent on webhook`,
  };
}

/**
 * Weekly digest — wraps existing builder; skips empty digests.
 * Still opt-in via User.weeklyDigestEnabled.
 */
export async function runWeeklyDigestJob() {
  const users = await prisma.user.findMany({
    where: {
      weeklyDigestEnabled: true,
      email: { not: null },
      deletedAt: null,
    },
    select: { id: true, email: true, username: true },
  });

  let sent = 0;
  let skippedEmpty = 0;
  for (const user of users) {
    if (!user.email) continue;
    const payload = await buildWeeklyDigest(user.id);
    if (!payload) continue;
    if (digestIsEmpty(payload)) {
      skippedEmpty += 1;
      continue;
    }
    const mail = weeklyDigestEmail(payload);
    const result = await sendEmail({
      to: user.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
    if (!result.ok) {
      console.error("[cron:weekly-digest] fail", user.username, result.error);
      continue;
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { weeklyDigestLastSentAt: new Date() },
    });
    sent += 1;
  }

  return {
    processed: sent,
    detail: `sent=${sent} skippedEmpty=${skippedEmpty} candidates=${users.length}`,
  };
}
