/** Client-only helpers for Web Push subscribe / iOS Home Screen gating. */

const PROMPT_KEY = "rowgon_web_push_prompt_v1";
const VAPID_KEY = "rowgon_web_push_vapid_v1";
/** The account this browser subscribed for, and the address it got. */
const OWNER_KEY = "rowgon_web_push_owner_v1";
const ENDPOINT_KEY = "rowgon_web_push_endpoint_v1";
/** Set by "Turn off", so nothing turns it back on by itself. */
const OFF_KEY = "rowgon_web_push_off_v1";

export type PushPromptPref =
  | { status: "never" }
  | { status: "snooze"; until: number }
  | { status: "dismissed_once" };

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS reports as MacIntel with touch
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const mq = window.matchMedia?.("(display-mode: standalone)")?.matches;
  const iosStandalone = Boolean(
    (navigator as Navigator & { standalone?: boolean }).standalone,
  );
  return Boolean(mq || iosStandalone);
}

/** iPhone/iPad Safari tab: never auto-prompt. Home Screen PWA: OK. */
export function canOfferWebPushPrompt(): boolean {
  if (typeof window === "undefined") return false;
  if (!("Notification" in window) || !("serviceWorker" in navigator)) {
    return false;
  }
  if (isIosDevice() && !isStandaloneDisplay()) return false;
  return true;
}

export function readPushPromptPref(): PushPromptPref | null {
  try {
    const raw = localStorage.getItem(PROMPT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PushPromptPref;
  } catch {
    return null;
  }
}

export function writePushPromptPref(pref: PushPromptPref | null) {
  try {
    if (!pref) localStorage.removeItem(PROMPT_KEY);
    else localStorage.setItem(PROMPT_KEY, JSON.stringify(pref));
  } catch {
    /* private mode */
  }
}

export function shouldAutoAskPush(): boolean {
  if (!canOfferWebPushPrompt()) return false;
  if (Notification.permission !== "default") return false;
  const pref = readPushPromptPref();
  if (!pref) return true;
  if (pref.status === "never") return false;
  if (pref.status === "snooze") return Date.now() >= pref.until;
  if (pref.status === "dismissed_once") return false;
  return true;
}

function urlBase64ToUint8Array(base64String: string): BufferSource {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

export type PushSupport =
  | { state: "ready" }
  | { state: "not-installed" | "unsupported" | "denied"; help: string };

/** What stands between this device and push, and what the person can do. */
export function pushSupport(): PushSupport {
  const ios = isIosDevice();
  // A Safari tab on iPhone has no push APIs at all, so this check comes first.
  if (ios && !isStandaloneDisplay()) {
    return {
      state: "not-installed",
      help: "In Safari, tap Share, then Add to Home Screen. Open Rowgon from that icon and turn notifications on there (needs iOS 16.4 or later).",
    };
  }
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return {
      state: "unsupported",
      help: ios
        ? "Update this iPhone or iPad to iOS 16.4 or later, then open Rowgon from the Home Screen again."
        : "This browser can’t receive push notifications. On Android use Chrome, Firefox or Samsung Internet, and leave private browsing.",
    };
  }
  if (Notification.permission === "denied") {
    return { state: "denied", help: deniedHelp(ios) };
  }
  return { state: "ready" };
}

function deniedHelp(ios: boolean) {
  if (ios) {
    return "Open the iPhone Settings app, tap Notifications, tap Rowgon, turn on Allow Notifications, then reopen Rowgon.";
  }
  if (/Android/.test(navigator.userAgent)) {
    return "Open this site’s settings from the address bar (or your browser’s Site settings), set Notifications to Allow, and check Android Settings, Apps, your browser, Notifications is on. Then reload.";
  }
  return "Open this site’s settings from the address bar, set Notifications to Allow, then reload.";
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch (err) {
    console.error("[web-push] SW register failed", err);
    return null;
  }
}

async function serverPushKey(): Promise<string | null> {
  const res = await fetch("/api/push/vapid-public", { credentials: "same-origin" });
  if (!res.ok) throw new Error(`Push setup check failed (${res.status}).`);
  const data = (await res.json()) as {
    configured?: boolean;
    publicKey?: string | null;
  };
  return data.configured && data.publicKey ? data.publicKey : null;
}

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}

/** Was this subscription created with the server's current public key? */
function madeWithKey(sub: PushSubscription, publicKey: string): boolean {
  const bound = sub.options?.applicationServerKey;
  if (!bound) return read(VAPID_KEY) === publicKey;
  const have = new Uint8Array(bound);
  const want = urlBase64ToUint8Array(publicKey) as Uint8Array;
  return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

export type PushResult =
  | { ok: true; transferred?: boolean }
  | { ok: false; error: string; ownedByOther?: boolean };

export const OTHER_ACCOUNT_HELP =
  "This device is subscribed to another account. Turn notifications on here to move them to this account.";

async function saveSubscription(
  sub: PushSubscription,
  extra: { sync?: boolean; owner?: string; oldEndpoint?: string },
): Promise<PushResult> {
  let detail = "";
  try {
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...sub.toJSON(), ...extra }),
    });
    const data = (await res.json()) as {
      userId?: string;
      transferred?: boolean;
      ownedByOther?: boolean;
      error?: string;
    };
    if (res.ok) {
      write(ENDPOINT_KEY, sub.endpoint);
      write(OWNER_KEY, data.userId ?? null);
      return { ok: true, transferred: data.transferred };
    }
    if (data.ownedByOther) {
      return { ok: false, ownedByOther: true, error: OTHER_ACCOUNT_HELP };
    }
    detail = data.error ?? "";
  } catch {
    /* offline or not JSON */
  }
  return {
    ok: false,
    error: `Couldn’t save this device’s push subscription. ${detail}`.trim(),
  };
}

/** Turning notifications on by hand: the one way a device changes account. */
export async function subscribeWebPush(
  options: { fresh?: boolean } = {},
): Promise<PushResult> {
  const support = pushSupport();
  if (support.state !== "ready") return { ok: false, error: support.help };

  // Ask before any network wait: iPhone and Firefox only show the question
  // while the tap that asked for it is still fresh.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return {
      ok: false,
      error:
        permission === "denied"
          ? deniedHelp(isIosDevice())
          : "Notification permission was not granted. Tap Enable again and choose Allow.",
    };
  }
  write(OFF_KEY, null);
  return attach({ fresh: options.fresh });
}

/** Subscribe with the current key and save it. `owner` marks a background restore. */
async function attach(options: {
  fresh?: boolean;
  owner?: string;
  oldEndpoint?: string;
}): Promise<PushResult> {
  try {
    const publicKey = await serverPushKey();
    if (!publicKey) {
      return { ok: false, error: "Push notifications aren’t set up on the server yet." };
    }
    const reg = await registerPushServiceWorker();
    if (!reg) return { ok: false, error: "Couldn’t register the notification worker." };
    await navigator.serviceWorker.ready;

    let sub = await reg.pushManager.getSubscription();
    let oldEndpoint = options.oldEndpoint;
    if (sub && (options.fresh || !madeWithKey(sub, publicKey))) {
      oldEndpoint = sub.endpoint;
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });

    const saved = await saveSubscription(sub, {
      oldEndpoint,
      ...(options.owner && { sync: true, owner: options.owner }),
    });
    if (!saved.ok) return saved;
    writePushPromptPref(null);
    write(VAPID_KEY, publicKey);
    return saved;
  } catch (err) {
    console.error("[web-push] subscribe failed", err);
    return {
      ok: false,
      error: isIosDevice()
        ? "Couldn’t create a push subscription. Open Rowgon from the Home Screen and tap Enable again."
        : "Couldn’t create a push subscription. Check your connection and tap Enable again.",
    };
  }
}

/** Who is signed in, and whose row is this address? Null when signed out. */
async function lookUpOwner(endpoint: string | undefined) {
  const res = await fetch("/api/push/status", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Push status check failed (${res.status}).`);
  return (await res.json()) as { userId?: string; state?: "mine" | "other" | "none" };
}

let refreshing: Promise<PushResult> | null = null;

/**
 * Keep this device's saved subscription working: subscribe again after a key
 * change or expiry, and restore the server's copy if it went missing. It only
 * ever does that for the account that turned notifications on.
 */
export function resubscribeIfPushKeyChanged() {
  refreshing ??= refreshSubscription().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function refreshSubscription(): Promise<PushResult> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { ok: true };
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return { ok: true };
  }
  if (read(OFF_KEY)) return { ok: true };
  try {
    const sub = await currentSubscription();
    // Nothing remembered means this person never turned it on, or turned it off.
    if (!sub && !read(VAPID_KEY)) return { ok: true };
    const who = await lookUpOwner(sub?.endpoint);
    if (!who) return { ok: true };
    const owner = read(OWNER_KEY);
    const rememberedHere = owner !== "" && who.userId === owner;
    if (!sub) {
      return rememberedHere
        ? attach({ owner, oldEndpoint: read(ENDPOINT_KEY) || undefined })
        : { ok: true };
    }
    const publicKey = await serverPushKey();
    if (!publicKey) return { ok: true };
    if (who.state === "other") {
      return { ok: false, ownedByOther: true, error: OTHER_ACCOUNT_HELP };
    }
    const ours = who.state === "mine" || rememberedHere;
    if (madeWithKey(sub, publicKey)) {
      if (!ours) return { ok: true };
      write(VAPID_KEY, publicKey);
      return saveSubscription(sub, { sync: true, owner: who.userId });
    }
    const oldEndpoint = sub.endpoint;
    if (!(await sub.unsubscribe())) {
      return {
        ok: false,
        error: "Couldn’t drop the old push subscription after the key change.",
      };
    }
    return ours ? attach({ owner: who.userId, oldEndpoint }) : { ok: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Couldn’t refresh this device’s push subscription.";
    return { ok: false, error: message };
  }
}

async function currentSubscription() {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** This browser's push address, if it has one. */
export async function currentPushEndpoint(): Promise<string | undefined> {
  try {
    return (await currentSubscription())?.endpoint;
  } catch {
    return undefined;
  }
}

/** What Settings shows for this device when push is possible here. */
export async function devicePushState(): Promise<"on" | "off" | "other"> {
  try {
    const sub = await currentSubscription();
    if (!sub || Notification.permission !== "granted" || read(OFF_KEY)) return "off";
    const who = await lookUpOwner(sub.endpoint).catch(() => undefined);
    if (who?.state === "other") return "other";
    // "On" only when the server holds this address for this account.
    return who?.state === "mine" ? "on" : "off";
  } catch {
    return "off";
  }
}

/** The address last saved from this browser, even if the browser has lost it. */
export function savedPushEndpoint() {
  return read(ENDPOINT_KEY);
}

export function savedPushOwner() {
  return read(OWNER_KEY);
}

/** Drop the browser subscription and everything remembered about it. */
export async function dropBrowserPush() {
  const sub = await currentSubscription().catch(() => null);
  const dropped = sub ? await sub.unsubscribe().catch(() => false) : true;
  write(VAPID_KEY, null);
  write(OWNER_KEY, null);
  write(ENDPOINT_KEY, null);
  // A subscription that would not go must not be saved again.
  if (!dropped) write(OFF_KEY, "1");
  return dropped;
}

/** Stop restoring for this account; the browser subscription stays. */
export function forgetPushOwner() {
  write(OWNER_KEY, null);
}

async function forgetEndpoint(endpoint: string) {
  const res = await fetch("/api/push/subscribe", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint }),
  }).catch(() => null);
  return Boolean(res?.ok);
}

/** Whether an old subscription from this browser could still show alerts. */
export function canStillShowPush() {
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

/** How many rows couldn't be told apart from this device, or null on failure. */
async function forgetThisDevice(): Promise<number | null> {
  const res = await fetch("/api/push/subscribe", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ thisDevice: true, legacy: canStillShowPush() }),
  }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { unidentified?: number }).unidentified ?? 0;
}

/** Turn off on this device, for good: it stays off until Enable is tapped. */
export async function unsubscribeWebPush(): Promise<PushResult> {
  write(OFF_KEY, "1");
  const sub = await currentSubscription().catch(() => null);
  const endpoint = sub?.endpoint ?? read(ENDPOINT_KEY);
  const dropped = sub ? await sub.unsubscribe().catch(() => false) : true;
  const lost = endpoint ? null : await forgetThisDevice();
  const forgotten = endpoint ? await forgetEndpoint(endpoint) : lost !== null;
  write(VAPID_KEY, null);
  write(OWNER_KEY, null);
  if (forgotten) write(ENDPOINT_KEY, null);
  if (lost) {
    return {
      ok: false,
      error: `This browser has lost its subscription, so ${lost} saved device(s) on your account couldn’t be checked against it and were left in place. Resetting your password removes them all.`,
    };
  }
  if (dropped && forgotten) return { ok: true };
  return {
    ok: false,
    error: forgotten
      ? "This browser wouldn’t drop its push subscription. The server no longer sends to it, and this device stays off."
      : dropped
        ? "Turned off in this browser, but the server copy couldn’t be removed. Try again when you’re online."
        : "Couldn’t turn notifications off. Try again.",
  };
}
