"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { pushAlertInboxForUsers } from "@/lib/ably-server";
import { prisma } from "@/lib/db";
import { pushDeviceLabel } from "@/lib/push-device";
import { findRosterAccount } from "@/lib/account-roster";
import { headers } from "next/headers";
import { getCurrentSessionId } from "@/lib/auth";
import {
  deviceUserAgent,
  liveSubscriptions,
  thisDeviceRows,
} from "@/lib/push-subscription-scope";
import { canManageWebPushKeys } from "@/lib/web-push-admin";
import {
  getWebPushVapidStatus,
  isWebPushConfigured,
  rotateWebPushVapidConfig,
  saveWebPushVapidConfig,
  sendWebPushToUsers,
  clearWebPushVapidOverride,
  getWebPushOverrideInfo,
  type WebPushOverrideInfo,
} from "@/lib/web-push-server";
import type { ActionResult } from "@/app/actions/auth";

export async function markAllNotificationsReadAction(): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await prisma.notification.updateMany({
      where: {
        userId: user.id,
        read: false,
        type: { notIn: ["CHAT_MESSAGE", "DM_REQUEST"] },
      },
      data: { read: true },
    });
    await pushAlertInboxForUsers([user.id]);
    revalidatePath("/app", "layout");
    revalidatePath("/app/notifications");
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not mark notifications read. Try again." };
  }
}

export async function markNotificationReadAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const id = String(formData.get("notificationId") ?? "");
  if (!id) return { ok: false, error: "Missing notification." };

  await prisma.notification.updateMany({
    where: { id, userId: user.id },
    data: { read: true },
  });

  await pushAlertInboxForUsers([user.id]);
  revalidatePath("/app", "layout");
  revalidatePath("/app/notifications");
  return { ok: true };
}

export type TestWebPushDevice = {
  label: string;
  current: boolean;
  outcome: "sent" | "no-subscription" | "other-account" | "gone" | "unsupported" | "error";
  status?: number;
};

export type TestWebPushResult =
  | {
      ok: true;
      sent: number;
      attempted: number;
      subscriptionCount: number;
      devices: TestWebPushDevice[];
    }
  | {
      ok: false;
      error: string;
      subscriptionCount?: number;
      devices?: TestWebPushDevice[];
    };

/**
 * Send one lock-screen push to each of the current user’s saved devices and
 * report what happened to each. `currentEndpoint` marks the asking device.
 */
export async function sendTestWebPushAction(
  currentEndpoint?: string,
): Promise<TestWebPushResult> {
  const user = await requireUser();
  const vapid = await getWebPushVapidStatus();
  if (!vapid.configured) {
    return {
      ok: false,
      error: "Web push isn’t configured on the server (missing VAPID keys).",
      subscriptionCount: 0,
    };
  }
  if (!vapid.pairValid) {
    return {
      ok: false,
      error: canManageWebPushKeys(user)
        ? "VAPID public and private keys don’t match on the server. Every push is rejected (usually HTTP 403). Repair or rotate the keys below."
        : "Phone notifications are temporarily unavailable. Try again later.",
      subscriptionCount: 0,
    };
  }
  if (!(await isWebPushConfigured())) {
    return {
      ok: false,
      error: "Web push isn’t configured on the server (missing VAPID keys).",
      subscriptionCount: 0,
    };
  }

  const here = currentEndpoint
    ? await prisma.webPushSubscription.findUnique({
        where: { endpoint: currentEndpoint },
        select: { userId: true },
      })
    : null;
  // Never counted as this person's device, and never sent to.
  const elsewhere = Boolean(here && here.userId !== user.id);
  const thisDevice: TestWebPushDevice = {
    label: "This device",
    current: true,
    outcome: elsewhere ? "other-account" : "no-subscription",
  };

  const count = await prisma.webPushSubscription.count({
    where: { userId: user.id, ...liveSubscriptions() },
  });
  if (count === 0) {
    return {
      ok: false,
      error: elsewhere
        ? "This device is subscribed to another account, so the test was not sent to it."
        : "No push subscription saved on the server for your account. Tap Enable / Re-save on this device, then try again.",
      subscriptionCount: 0,
      devices: currentEndpoint ? [thisDevice] : undefined,
    };
  }

  const result = await sendWebPushToUsers([user.id], {
    title: "Rowgon test",
    body: "Push is working on this device.",
    url: "/app/settings",
    tag: "rowgon-test",
    urgency: "high",
  });

  const devices: TestWebPushDevice[] = result.devices.map((device) => ({
    label: pushDeviceLabel(device.userAgent),
    current: device.endpoint === currentEndpoint,
    outcome: device.outcome,
    status: device.status,
  }));
  if (!devices.some((device) => device.current)) {
    devices.unshift(thisDevice);
  }

  if (result.sent === 0) {
    return {
      ok: false,
      subscriptionCount: count,
      devices,
      error:
        result.failed > 0
          ? canManageWebPushKeys(user)
            ? `Push provider rejected the send (${result.attempted} device(s)${result.lastError ? `: ${result.lastError}` : ""}). If you see 403, the VAPID keys don’t match — repair or rotate them below.`
            : "Phone notifications could not be delivered. Try again later."
          : result.devices.some((d) => d.outcome === "unsupported")
            ? "Saved addresses that aren’t from a supported push service were removed. Tap Enable notifications, then Send test again."
            : result.stale > 0
            ? "Saved subscriptions were stale and removed. Tap Re-save on this device, then Send test again."
            : (result.lastError ?? "No active subscriptions to send to. Tap Enable notifications again."),
    };
  }

  return {
    ok: true,
    sent: result.sent,
    attempted: result.attempted,
    subscriptionCount: count,
    devices,
  };
}

export async function saveWebPushVapidAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  if (!canManageWebPushKeys(user)) {
    return { ok: false, error: "Only a site admin can change push keys." };
  }
  const publicKey = String(formData.get("publicKey") ?? "");
  const privateKey = String(formData.get("privateKey") ?? "");
  const subject = String(formData.get("subject") ?? "").trim();

  const result = await saveWebPushVapidConfig({
    publicKey,
    privateKey,
    subject: subject || undefined,
    updatedById: user.id,
  });
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/app/settings");
  revalidatePath("/app/settings/phone");
  return { ok: true };
}

/** Stop using the keys saved in the database; Vercel's pair takes over. */
export async function clearWebPushVapidOverrideAction(): Promise<
  ActionResult & { override?: WebPushOverrideInfo }
> {
  const user = await requireUser();
  if (!canManageWebPushKeys(user)) {
    return { ok: false, error: "Only a site admin can change push keys." };
  }
  const result = await clearWebPushVapidOverride(user.id);
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath("/app/settings");
  revalidatePath("/app/settings/phone");
  return { ok: true, override: await getWebPushOverrideInfo() };
}

/** Generate a fresh VAPID pair. Existing devices must subscribe again. */
export async function rotateWebPushVapidAction(): Promise<
  ActionResult & { publicKey?: string }
> {
  const user = await requireUser();
  if (!canManageWebPushKeys(user)) {
    return { ok: false, error: "Only a site admin can change push keys." };
  }
  const result = await rotateWebPushVapidConfig(user.id);
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath("/app/settings");
  revalidatePath("/app/settings/phone");
  return { ok: true, publicKey: result.publicKey };
}

/**
 * Before sign-out or removal: stop one account's alerts to this device. Only an
 * account saved on this device can be released. `kept` means another account
 * still uses the address, so the browser must not drop it. With no address to
 * go by, the rows recognisably this device's are removed.
 */
export async function releasePushForAccountAction(
  userId: string,
  endpoint: string,
  opts: { legacy?: boolean } = {},
): Promise<{ kept: boolean }> {
  const user = await requireUser();
  const saved = userId === user.id ? null : await findRosterAccount(userId);
  if (userId !== user.id && !saved) {
    throw new Error("That account isn’t saved on this device.");
  }
  if (endpoint) {
    await prisma.webPushSubscription.deleteMany({ where: { userId, endpoint } });
    return {
      kept: (await prisma.webPushSubscription.count({ where: { endpoint } })) > 0,
    };
  }
  const sessionId = saved
    ? ((await prisma.session.findFirst({
        where: { token: saved.token, userId },
        select: { id: true },
      }))?.id ?? null)
    : await getCurrentSessionId();
  const userAgent = deviceUserAgent((await headers()).get("user-agent"));
  if (sessionId || (opts.legacy && userAgent)) {
    await prisma.webPushSubscription.deleteMany({
      where: thisDeviceRows({ userId, sessionId, userAgent, legacy: Boolean(opts.legacy) }),
    });
  }
  return { kept: false };
}
