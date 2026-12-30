"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { pushAlertInboxForUsers } from "@/lib/ably-server";
import { prisma } from "@/lib/db";
import { pushDeviceLabel } from "@/lib/push-device";
import { canManageWebPushKeys } from "@/lib/web-push-admin";
import {
  getWebPushVapidStatus,
  isWebPushConfigured,
  rotateWebPushVapidConfig,
  saveWebPushVapidConfig,
  sendWebPushToUsers,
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
  outcome: "sent" | "no-subscription" | "gone" | "error";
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

  const count = await prisma.webPushSubscription.count({
    where: { userId: user.id },
  });
  if (count === 0) {
    return {
      ok: false,
      error:
        "No push subscription saved on the server for your account. Tap Enable / Re-save on this device, then try again.",
      subscriptionCount: 0,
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
    devices.unshift({ label: "This device", current: true, outcome: "no-subscription" });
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
