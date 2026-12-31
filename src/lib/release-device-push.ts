"use client";

import { releasePushForAccountAction } from "@/app/actions/notifications";
import {
  canStillShowPush,
  currentPushEndpoint,
  dropBrowserPush,
  forgetPushOwner,
  savedPushEndpoint,
  savedPushOwner,
} from "@/lib/web-push-client";

/**
 * Run before signing out of, or removing, an account on this device, while the
 * session can still authorise it. Never blocks the sign-out.
 */
export async function releaseDevicePush(userId: string) {
  try {
    const endpoint = (await currentPushEndpoint()) ?? savedPushEndpoint();
    const owner = savedPushOwner();
    let kept = false;
    try {
      kept = (
        await releasePushForAccountAction(userId, endpoint, { legacy: canStillShowPush() })
      ).kept;
    } catch (err) {
      console.error("[web-push] could not release this device", err);
    }
    // Another account's alerts stay; this one is no longer restored.
    if (kept || (owner && owner !== userId)) {
      if (owner === userId) forgetPushOwner();
      return;
    }
    await dropBrowserPush();
  } catch (err) {
    console.error("[web-push] sign-out cleanup failed", err);
  }
}
