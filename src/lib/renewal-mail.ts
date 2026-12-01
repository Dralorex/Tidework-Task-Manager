import "server-only";
import { prisma } from "@/lib/db";
import { renewalPaidEmail, renewalReminderEmail } from "@/lib/email-templates";
import { sendEmail } from "@/lib/mail";
import { PLANS, formatUsdFromCents, type PlanId } from "@/lib/plans";

function denverDate(date: Date) {
  return date.toLocaleDateString("en-US", {
    timeZone: "America/Denver",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export async function sendRenewalReminders() {
  const now = new Date();
  const soon = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  const rows = await prisma.workspaceBilling.findMany({
    where: {
      plan: { not: "FREE" },
      stripeSubscriptionId: { not: null },
      currentPeriodEnd: { gt: now, lte: soon },
    },
    include: {
      workspace: {
        select: {
          name: true,
          owner: {
            select: { email: true, username: true, emailRenewals: true },
          },
        },
      },
    },
  });
  let sent = 0;
  for (const row of rows) {
    const owner = row.workspace.owner;
    const periodEnd = row.currentPeriodEnd;
    if (!owner.email || !owner.emailRenewals || !periodEnd) continue;
    if (row.renewalReminderPeriodEnd?.getTime() === periodEnd.getTime()) continue;
    const planName = PLANS[row.plan as PlanId]?.name ?? row.plan;
    const mail = renewalReminderEmail({
      username: owner.username,
      workspaceName: row.workspace.name,
      planName,
      renewsOn: denverDate(periodEnd),
    });
    const result = await sendEmail({
      to: owner.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
    if (!result.ok) continue;
    await prisma.workspaceBilling.update({
      where: { id: row.id },
      data: { renewalReminderPeriodEnd: periodEnd },
    });
    sent += 1;
  }
  return sent;
}

export async function sendRenewalPaidMail(opts: {
  workspaceId: string;
  amountPaidCents: number | null;
}) {
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId: opts.workspaceId },
    include: {
      workspace: {
        select: {
          name: true,
          owner: {
            select: { email: true, username: true, emailRenewals: true },
          },
        },
      },
    },
  });
  const owner = billing?.workspace.owner;
  if (!billing || !owner?.email || !owner.emailRenewals) return;
  const planName = PLANS[billing.plan as PlanId]?.name ?? billing.plan;
  const paidThrough = billing.currentPeriodEnd
    ? denverDate(billing.currentPeriodEnd)
    : "the next period";
  const mail = renewalPaidEmail({
    username: owner.username,
    workspaceName: billing.workspace.name,
    planName,
    paidThrough,
    amountLabel:
      opts.amountPaidCents != null && opts.amountPaidCents > 0
        ? formatUsdFromCents(opts.amountPaidCents)
        : "",
  });
  await sendEmail({
    to: owner.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  });
}
