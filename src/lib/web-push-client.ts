/** Client-only helpers for Web Push subscribe / iOS Home Screen gating. */

const PROMPT_KEY = "rowgon_web_push_prompt_v1";
const VAPID_KEY = "rowgon_web_push_vapid_v1";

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

function rememberedKey(): string {
  try {
    return localStorage.getItem(VAPID_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberKey(key: string | null) {
  try {
    if (key) localStorage.setItem(VAPID_KEY, key);
    else localStorage.removeItem(VAPID_KEY);
  } catch {
    /* private mode */
  }
}

/** Was this subscription created with the server's current public key? */
function madeWithKey(sub: PushSubscription, publicKey: string): boolean {
  const bound = sub.options?.applicationServerKey;
  if (!bound) return rememberedKey() === publicKey;
  const have = new Uint8Array(bound);
  const want = urlBase64ToUint8Array(publicKey) as Uint8Array;
  return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

async function saveSubscription(
  sub: PushSubscription,
  extra: { sync?: boolean; oldEndpoint?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  let detail = "";
  try {
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...sub.toJSON(), ...extra }),
    });
    if (res.ok) return { ok: true };
    detail = ((await res.json()) as { error?: string }).error ?? "";
  } catch {
    /* offline or not JSON */
  }
  return {
    ok: false,
    error: `Couldn’t save this device’s push subscription. ${detail}`.trim(),
  };
}

export async function subscribeWebPush(
  options: { fresh?: boolean } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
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

  try {
    const publicKey = await serverPushKey();
    if (!publicKey) {
      return { ok: false, error: "Push notifications aren’t set up on the server yet." };
    }
    const reg = await registerPushServiceWorker();
    if (!reg) return { ok: false, error: "Couldn’t register the notification worker." };
    await navigator.serviceWorker.ready;

    let sub = await reg.pushManager.getSubscription();
    let oldEndpoint: string | undefined;
    if (sub && (options.fresh || !madeWithKey(sub, publicKey))) {
      oldEndpoint = sub.endpoint;
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });

    const saved = await saveSubscription(sub, { oldEndpoint });
    if (!saved.ok) return saved;
    writePushPromptPref(null);
    rememberKey(publicKey);
    return { ok: true };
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

let refreshing: Promise<{ ok: true } | { ok: false; error: string }> | null = null;

/**
 * Keep this device's saved subscription working: subscribe again after a key
 * change or expiry, and restore the server's copy if it went missing.
 */
export function resubscribeIfPushKeyChanged() {
  refreshing ??= refreshSubscription().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function refreshSubscription(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { ok: true };
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return { ok: true };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    // Nothing remembered means this person never turned it on, or turned it off.
    if (!sub) return rememberedKey() ? subscribeWebPush() : { ok: true };
    const publicKey = await serverPushKey();
    if (!publicKey) return { ok: true };
    if (madeWithKey(sub, publicKey)) {
      rememberKey(publicKey);
      return saveSubscription(sub, { sync: true });
    }
    const oldEndpoint = sub.endpoint;
    if (!(await sub.unsubscribe())) {
      return {
        ok: false,
        error: "Couldn’t drop the old push subscription after the key change.",
      };
    }
    if (oldEndpoint) await forgetEndpoint(oldEndpoint);
    return subscribeWebPush();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Couldn’t refresh this device’s push subscription.";
    return { ok: false, error: message };
  }
}

/** This browser's push address, if it has one. */
export async function currentPushEndpoint(): Promise<string | undefined> {
  if (!("serviceWorker" in navigator)) return undefined;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    return (await reg?.pushManager.getSubscription())?.endpoint;
  } catch {
    return undefined;
  }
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

export async function unsubscribeWebPush(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  rememberKey(null);
  if (!("serviceWorker" in navigator)) return { ok: true };
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return { ok: true };
  const endpoint = sub.endpoint;
  const dropped = await sub.unsubscribe().catch(() => false);
  const forgotten = await forgetEndpoint(endpoint);
  return dropped || forgotten
    ? { ok: true }
    : { ok: false, error: "Couldn’t turn notifications off. Try again." };
}
