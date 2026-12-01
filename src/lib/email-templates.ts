import { getAppBaseUrl } from "@/lib/mail";

export function contactFooter(unsubscribeUrl?: string) {
  const unsubHtml = unsubscribeUrl
    ? `<p style="margin:8px 0 0;font-size:12px;"><a href="${unsubscribeUrl}" style="color:rgba(10,61,69,0.7);">Email preferences</a></p>`
    : "";
  const unsubText = unsubscribeUrl ? `\nEmail preferences: ${unsubscribeUrl}` : "";
  return {
    html: `<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:rgba(10,61,69,0.55);">
      Contact us at Rowgon<br />
      Phone Number: (801) 901-0006<br />
      Email: <a href="mailto:support@rowgon.com" style="color:rgba(10,61,69,0.7);">support@rowgon.com</a>
    </p>${unsubHtml}`,
    text: `\nContact us at Rowgon\nPhone Number: (801) 901-0006\nEmail: support@rowgon.com${unsubText}\n`,
  };
}

export function emailPreferencesUrl() {
  return `${getAppBaseUrl()}/app/email-preferences`;
}

function shell(
  title: string,
  bodyHtml: string,
  bodyText: string,
  unsubscribeUrl?: string,
) {
  const brand = "Rowgon";
  const footer = contactFooter(unsubscribeUrl ?? emailPreferencesUrl());
  return {
    html: `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#E8F7F6;font-family:Georgia,'Times New Roman',serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#E8F7F6;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px;border:1px solid rgba(10,61,69,0.12);">
            <tr>
              <td style="color:#0A3D45;">
                <p style="margin:0 0 8px;font-size:22px;font-weight:700;">${brand}</p>
                <h1 style="margin:0 0 16px;font-size:24px;line-height:1.3;">${title}</h1>
                ${bodyHtml}
                ${footer.html}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
    text: `${brand}\n\n${title}\n\n${bodyText}\n${footer.text}`,
  };
}

export function emailVerificationCodeEmail(opts: {
  username: string;
  code: string;
  email: string;
}) {
  return {
    subject: "Your Rowgon verification code",
    ...shell(
      "Confirm your email",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(opts.username)}, use this code to confirm
        <strong>${escapeHtml(opts.email)}</strong> on Rowgon:
      </p>
      <p style="margin:0 0 20px;font-size:36px;letter-spacing:0.35em;font-weight:700;color:#0A3D45;">
        ${escapeHtml(opts.code)}
      </p>
      <p style="margin:0;font-size:14px;line-height:1.5;color:rgba(10,61,69,0.7);">
        This code expires in 15 minutes. If you didn’t request it, you can ignore this email.
      </p>`,
      `Hi @${opts.username}, your Rowgon verification code for ${opts.email} is: ${opts.code}\n\nIt expires in 15 minutes.`,
    ),
  };
}

export function welcomeAccountEmail(opts: {
  username: string;
  nickname?: string | null;
}) {
  const name = opts.nickname?.trim() || opts.username;
  const appUrl = getAppBaseUrl();
  return {
    subject: "Welcome to Rowgon",
    ...shell(
      "Thanks for creating your account",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi ${escapeHtml(name)}, thanks for joining Rowgon. Your account is ready —
        you can sign in anytime with your username <strong>@${escapeHtml(opts.username)}</strong>.
      </p>
      <p style="margin:0 0 20px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        This email confirms the address on your account so you can reset your password if you ever need to.
      </p>
      <p style="margin:0;">
        <a href="${appUrl}/app" style="display:inline-block;background:#0A3D45;color:#E8F7F6;text-decoration:none;padding:12px 18px;border-radius:999px;font-size:14px;">
          Open Rowgon
        </a>
      </p>`,
      `Hi ${name}, thanks for joining Rowgon. Your account is ready — sign in with @${opts.username}.\n\nOpen Rowgon: ${appUrl}/app`,
    ),
  };
}

export function paymentFailedEmail(opts: {
  username: string;
  workspaceName: string;
  graceDays: number;
}) {
  const appUrl = getAppBaseUrl();
  return {
    subject: `Payment failed for “${opts.workspaceName}”`,
    ...shell(
      "Update your payment method",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(opts.username)}, we couldn’t charge the card on file for
        workspace <strong>${escapeHtml(opts.workspaceName)}</strong>.
      </p>
      <p style="margin:0 0 20px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        You have about ${opts.graceDays} days to update billing before paid features
        may be restricted. Your data stays safe.
      </p>
      <p style="margin:0;">
        <a href="${appUrl}/app" style="display:inline-block;background:#0A3D45;color:#E8F7F6;text-decoration:none;padding:12px 18px;border-radius:999px;font-size:14px;">
          Open billing in Rowgon
        </a>
      </p>`,
      `Hi @${opts.username}, payment failed for workspace “${opts.workspaceName}”. Update your card within ~${opts.graceDays} days. Open Rowgon: ${appUrl}/app`,
    ),
  };
}

export function emailCodeLockAlertEmail(opts: {
  username: string;
  reason: "attempts" | "resends";
  lockMinutes: number;
}) {
  const reasonHtml =
    opts.reason === "attempts"
      ? "several incorrect verification codes were entered"
      : "a verification code was resent too many times";
  const reasonText =
    opts.reason === "attempts"
      ? "several incorrect verification codes were entered"
      : "a verification code was resent too many times";
  return {
    subject: "Rowgon temporarily locked email verification",
    ...shell(
      "Verification paused",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(opts.username)}, we paused email verification on your Rowgon
        account because ${reasonHtml}.
      </p>
      <p style="margin:0;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        You can try again in about <strong>${opts.lockMinutes} minutes</strong>.
        If this wasn’t you, change your password after you regain access.
      </p>`,
      `Hi @${opts.username}, we paused email verification because ${reasonText}. Try again in about ${opts.lockMinutes} minutes. If this wasn’t you, change your password after you regain access.`,
    ),
  };
}

export function passwordResetEmail(opts: { username: string; code: string }) {
  return {
    subject: "Your Rowgon password reset code",
    code: opts.code,
    ...shell(
      "Password reset",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        We received a request to reset the password for <strong>@${escapeHtml(opts.username)}</strong>.
      </p>
      <p style="margin:0 0 20px;font-size:36px;letter-spacing:0.35em;font-weight:700;color:#0A3D45;">
        ${escapeHtml(opts.code)}
      </p>
      <p style="margin:0;font-size:14px;line-height:1.5;color:rgba(10,61,69,0.7);">
        Enter this code on the Rowgon website to choose a new password. It expires in 15 minutes.
        If you didn’t ask for a reset, you can ignore this email.
      </p>`,
      `Reset the password for @${opts.username}.\n\nYour code: ${opts.code}\n\nEnter it on the Rowgon website within 15 minutes.\n\nIf you didn’t ask for a reset, ignore this email.`,
    ),
  };
}

export function renewalReminderEmail(opts: {
  username: string;
  workspaceName: string;
  planName: string;
  renewsOn: string;
}) {
  return {
    subject: `${opts.workspaceName} renews on ${opts.renewsOn}`,
    ...shell(
      "Your plan renews soon",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(opts.username)}, <strong>${escapeHtml(opts.workspaceName)}</strong> is on ${escapeHtml(opts.planName)} and renews on ${escapeHtml(opts.renewsOn)}.
      </p>
      <p style="margin:0;font-size:16px;line-height:1.5;color:#0A3D45;">-Rowgon</p>`,
      `Hi @${opts.username}, ${opts.workspaceName} is on ${opts.planName} and renews on ${opts.renewsOn}.\n\n-Rowgon`,
    ),
  };
}

export function renewalPaidEmail(opts: {
  username: string;
  workspaceName: string;
  planName: string;
  paidThrough: string;
  amountLabel: string;
}) {
  return {
    subject: `${opts.workspaceName} renewed`,
    ...shell(
      "Your plan renewed",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(opts.username)}, <strong>${escapeHtml(opts.workspaceName)}</strong> renewed.
        ${escapeHtml(opts.planName)} is paid through ${escapeHtml(opts.paidThrough)}${opts.amountLabel ? ` (${escapeHtml(opts.amountLabel)})` : ""}.
      </p>
      <p style="margin:0;font-size:16px;line-height:1.5;color:#0A3D45;">-Rowgon</p>`,
      `Hi @${opts.username}, ${opts.workspaceName} renewed. ${opts.planName} is paid through ${opts.paidThrough}${opts.amountLabel ? ` (${opts.amountLabel})` : ""}.\n\n-Rowgon`,
    ),
  };
}

export function taskStorageFullEmail(opts: { workspaceName: string }) {
  const name = opts.workspaceName.trim() || "your workspace";
  return {
    subject: "Task Storage Full",
    ...shell(
      "Task Storage Full",
      `<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Task storage for <strong>${escapeHtml(name)}</strong> is full. New tasks can’t be created until some completed history or tasks are removed.
      </p>
      <p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Open the workspace and use the menu on Completed to delete history or whole tasks.
      </p>
      <p style="margin:0;font-size:16px;line-height:1.5;color:#0A3D45;">-Rowgon</p>`,
      `Task storage for ${name} is full. New tasks can’t be created until some completed history or tasks are removed.\n\nOpen the workspace and use the menu on Completed to delete history or whole tasks.\n\n-Rowgon`,
    ),
  };
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
