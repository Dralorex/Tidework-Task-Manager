import "server-only";
import { createECDH } from "crypto";
import webpush from "web-push";
import { prisma } from "@/lib/db";
import { isPushServiceUrl } from "@/lib/push-subscription-rules";
import { liveSubscriptions } from "@/lib/push-subscription-scope";

export type WebPushPayload = {
  title: string;
  body: string;
  /** Deep link opened when the notification is tapped. */
  url?: string;
  tag?: string;
  /** Default high — chat alerts should wake the device. */
  urgency?: "very-low" | "low" | "normal" | "high";
};

export type WebPushVapidStatus = {
  configured: boolean;
  /** Public/private form a valid ECDH pair (required for sends). */
  pairValid: boolean;
  /** Credentials come from DB override vs process env. */
  source: "database" | "env" | "none";
  publicKey: string | null;
  publicKeyPrefix: string | null;
};

type VapidCreds = {
  publicKey: string;
  privateKey: string;
  subject: string;
  source: "database" | "env";
};

let appliedFingerprint: string | null = null;

function urlBase64ToBuffer(base64String: string): Buffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(base64, "base64");
}

/** True when private key derives to the given public key (uncompressed P-256). */
export function vapidKeysMatch(publicKey: string, privateKey: string): boolean {
  try {
    const pub = urlBase64ToBuffer(publicKey.trim());
    const priv = urlBase64ToBuffer(privateKey.trim());
    if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) return false;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(priv);
    return ecdh.getPublicKey(null, "uncompressed").equals(pub);
  } catch {
    return false;
  }
}

const DEFAULT_SUBJECT = "mailto:noreply@rowgon.com";

/**
 * Push services refuse a subject that isn't a mailto: or https: URL, and the
 * library throws on a bare address such as "Team <a@b.com>".
 */
export function vapidSubject(raw: string | null | undefined): string {
  const value = raw?.trim() ?? "";
  if (/^https:\/\/\S+$/.test(value)) return value;
  const email = value.match(/[^\s<>:]+@[^\s<>]+\.[^\s<>]+/)?.[0];
  return email ? `mailto:${email}` : DEFAULT_SUBJECT;
}

function envCreds(): VapidCreds | null {
  const publicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject = vapidSubject(
    process.env.WEB_PUSH_VAPID_SUBJECT?.trim() || process.env.EMAIL_REPLY_TO,
  );
  return { publicKey, privateKey, subject, source: "env" };
}

async function dbCreds(): Promise<VapidCreds | null> {
  try {
    const row = await prisma.webPushVapidConfig.findUnique({
      where: { id: "default" },
    });
    if (!row?.publicKey?.trim() || !row?.privateKey?.trim()) return null;
    return {
      publicKey: row.publicKey.trim(),
      privateKey: row.privateKey.trim(),
      subject: vapidSubject(row.subject),
      source: "database",
    };
  } catch (err) {
    // Table may not exist until migrate finishes on a fresh deploy.
    console.warn("[web-push] could not read VAPID config table", err);
    return null;
  }
}

/**
 * Prefer a valid DB override, then a valid env pair, then any configured pair
 * (so status can still report mismatch).
 */
async function resolveVapidCreds(): Promise<VapidCreds | null> {
  const fromDb = await dbCreds();
  if (fromDb && vapidKeysMatch(fromDb.publicKey, fromDb.privateKey)) {
    return fromDb;
  }
  const fromEnv = envCreds();
  if (fromEnv && vapidKeysMatch(fromEnv.publicKey, fromEnv.privateKey)) {
    return fromEnv;
  }
  // Prefer DB even if invalid (operator just saved) for clear error paths.
  if (fromDb) return fromDb;
  return fromEnv;
}

function applyVapid(creds: VapidCreds) {
  const fingerprint = `${creds.source}:${creds.publicKey}:${creds.privateKey}:${creds.subject}`;
  if (appliedFingerprint === fingerprint) return;
  webpush.setVapidDetails(creds.subject, creds.publicKey, creds.privateKey);
  appliedFingerprint = fingerprint;
}

/** Clear cached web-push library state after saving new keys. */
export function resetWebPushVapidCache() {
  appliedFingerprint = null;
}

export async function getWebPushVapidStatus(): Promise<WebPushVapidStatus> {
  const creds = await resolveVapidCreds();
  if (!creds) {
    return {
      configured: false,
      pairValid: false,
      source: "none",
      publicKey: null,
      publicKeyPrefix: null,
    };
  }
  const pairValid = vapidKeysMatch(creds.publicKey, creds.privateKey);
  return {
    configured: true,
    pairValid,
    source: creds.source,
    publicKey: creds.publicKey,
    publicKeyPrefix: creds.publicKey.slice(0, 12),
  };
}

export async function isWebPushConfigured(): Promise<boolean> {
  const status = await getWebPushVapidStatus();
  return status.configured && status.pairValid;
}

export async function getWebPushPublicKey(): Promise<string | null> {
  const status = await getWebPushVapidStatus();
  return status.publicKey;
}

async function ensureVapid(): Promise<boolean> {
  const creds = await resolveVapidCreds();
  if (!creds) return false;
  if (!vapidKeysMatch(creds.publicKey, creds.privateKey)) {
    console.error(
      "[web-push] VAPID public/private keys do not match — all sends will fail (403). Fix Vercel env or save a matching pair in Settings.",
    );
    return false;
  }
  applyVapid(creds);
  return true;
}

export type WebPushDeviceResult = {
  id: string;
  endpoint: string;
  userAgent: string | null;
  /** "sent" means the push service accepted it, not that the phone showed it. */
  outcome: "sent" | "gone" | "unsupported" | "error";
  /** HTTP status from the push service, when it answered. */
  status?: number;
};

export type WebPushSendResult = {
  attempted: number;
  sent: number;
  stale: number;
  failed: number;
  devices: WebPushDeviceResult[];
  lastError?: string;
};

const TITLE_LIMIT = 120;
const BODY_LIMIT = 300;

/** Push services reject payloads near 4 KB, so long messages are shortened. */
function clip(text: string, limit: number) {
  const chars = Array.from(text);
  return chars.length <= limit ? text : `${chars.slice(0, limit - 1).join("")}…`;
}

function nothingSent(lastError?: string): WebPushSendResult {
  return { attempted: 0, sent: 0, stale: 0, failed: 0, devices: [], lastError };
}

/**
 * Send OS / lock-screen notifications to subscribed browsers.
 * Gone subscriptions (410/404) are deleted. Never throws: the change that
 * raised the alert has already been saved.
 */
export async function sendWebPushToUsers(
  userIds: string[],
  payload: WebPushPayload,
): Promise<WebPushSendResult> {
  try {
    return await deliver(userIds, payload);
  } catch (err) {
    console.error("[web-push] send could not run", err);
    return nothingSent("Couldn’t send push notifications.");
  }
}

async function deliver(
  userIds: string[],
  payload: WebPushPayload,
): Promise<WebPushSendResult> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (unique.length === 0) return nothingSent();
  if (!(await ensureVapid())) {
    console.error("[web-push] not configured or VAPID pair invalid");
    return nothingSent(
      "Web push not configured or VAPID public/private keys don’t match.",
    );
  }

  const subs = await prisma.webPushSubscription.findMany({
    where: { userId: { in: unique }, ...liveSubscriptions() },
  });
  if (subs.length === 0) {
    console.warn("[web-push] no subscriptions for users", unique.length);
    return nothingSent();
  }

  const body = JSON.stringify({
    title: clip(payload.title, TITLE_LIMIT),
    body: clip(payload.body, BODY_LIMIT),
    url: payload.url ?? "/app/notifications",
    tag: payload.tag,
  });
  const urgency = payload.urgency ?? "high";
  let lastError: string | undefined;

  const devices = await Promise.all(
    subs.map(async (sub): Promise<WebPushDeviceResult> => {
      const device = { id: sub.id, endpoint: sub.endpoint, userAgent: sub.userAgent };
      // Rows saved before addresses were checked are removed, never sent to.
      if (!isPushServiceUrl(sub.endpoint)) {
        console.error("[web-push] removed unsupported push address", sub.id);
        return { ...device, outcome: "unsupported" };
      }
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          body,
          { TTL: 60 * 60 * 12, urgency, timeout: 10_000 },
        );
        return { ...device, outcome: "sent" };
      } catch (err) {
        const failure = (err ?? {}) as { statusCode?: unknown; body?: unknown };
        const status = Number(failure.statusCode) || undefined;
        if (status === 404 || status === 410) {
          return { ...device, outcome: "gone", status };
        }
        const message = err instanceof Error ? err.message : "unknown send error";
        lastError = status ? `${message} (HTTP ${status})` : message;
        console.error(
          "[web-push] send failed",
          sub.id,
          status ?? "no status",
          message,
          typeof failure.body === "string" ? failure.body.slice(0, 200) : "",
        );
        return { ...device, outcome: "error", status };
      }
    }),
  );

  const staleIds = devices.filter((d) => d.outcome === "gone").map((d) => d.id);
  const unusable = devices.filter((d) => d.outcome === "unsupported").map((d) => d.id);
  if (staleIds.length + unusable.length > 0) {
    await prisma.webPushSubscription.deleteMany({
      where: { id: { in: [...staleIds, ...unusable] } },
    });
  }

  return {
    attempted: subs.length,
    sent: devices.filter((d) => d.outcome === "sent").length,
    stale: staleIds.length,
    failed: devices.filter((d) => d.outcome === "error").length,
    devices,
    lastError,
  };
}

/** Per-user payloads (e.g. chat fan-out with different titles). */
export async function sendWebPushMessages(
  messages: { userId: string; payload: WebPushPayload }[],
): Promise<void> {
  const byKey = new Map<string, { userIds: string[]; payload: WebPushPayload }>();
  for (const m of messages) {
    if (!m.userId) continue;
    const key = `${m.payload.title}\0${m.payload.body}\0${m.payload.url ?? ""}\0${m.payload.tag ?? ""}`;
    const entry = byKey.get(key);
    if (entry) entry.userIds.push(m.userId);
    else byKey.set(key, { userIds: [m.userId], payload: m.payload });
  }

  await Promise.all(
    [...byKey.values()].map(({ userIds, payload }) =>
      sendWebPushToUsers(userIds, payload),
    ),
  );
}

/** Persist a matching VAPID pair (DB override). */
export async function saveWebPushVapidConfig(input: {
  publicKey: string;
  privateKey: string;
  subject?: string;
  updatedById?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const publicKey = input.publicKey.trim();
  const privateKey = input.privateKey.trim();
  const subject =
    input.subject?.trim() ||
    process.env.WEB_PUSH_VAPID_SUBJECT?.trim() ||
    "mailto:noreply@rowgon.com";

  if (!publicKey || !privateKey) {
    return { ok: false, error: "Public and private keys are required." };
  }
  if (!vapidKeysMatch(publicKey, privateKey)) {
    return {
      ok: false,
      error:
        "Those keys don’t match each other. Paste a public/private pair from the same `npx web-push generate-vapid-keys` run.",
    };
  }

  const previous = await resolveVapidCreds();
  const keyChanged = !previous || previous.publicKey !== publicKey;
  await prisma.$transaction(async (tx) => {
    await tx.webPushVapidConfig.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        publicKey,
        privateKey,
        subject,
        updatedById: input.updatedById ?? null,
      },
      update: {
        publicKey,
        privateKey,
        subject,
        updatedById: input.updatedById ?? null,
      },
    });
    // Browser subscriptions are bound to the public key they were created with.
    if (keyChanged) {
      await tx.webPushSubscription.deleteMany({});
    }
  });
  resetWebPushVapidCache();
  return { ok: true };
}

/**
 * Replace the current pair with a fresh one and drop saved device
 * subscriptions so each device re-subscribes with the new public key.
 * The private key stays on the server.
 */
export async function rotateWebPushVapidConfig(updatedById: string): Promise<
  | { ok: true; publicKey: string; subscriptionsCleared: number }
  | { ok: false; error: string }
> {
  const generated = webpush.generateVAPIDKeys();
  const current = await resolveVapidCreds();
  const subscriptionsCleared = await prisma.webPushSubscription.count();
  const saved = await saveWebPushVapidConfig({
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: current?.subject,
    updatedById,
  });
  if (!saved.ok) return saved;
  return {
    ok: true,
    publicKey: generated.publicKey,
    subscriptionsCleared,
  };
}

/** What a site admin is told about the database override. No key material. */
export type WebPushOverrideInfo = {
  /** "ignored" is a saved pair that doesn't match, so Vercel's is used. */
  state: "none" | "active" | "ignored" | "cleared";
  changedAt: string | null;
  changedBy: string | null;
  /** Whether clearing would leave a working pair behind. */
  envUsable: boolean;
};

function usableEnvCreds() {
  const env = envCreds();
  return env && vapidKeysMatch(env.publicKey, env.privateKey) ? env : null;
}

export async function getWebPushOverrideInfo(): Promise<WebPushOverrideInfo> {
  const row = await prisma.webPushVapidConfig.findUnique({ where: { id: "default" } });
  const envUsable = Boolean(usableEnvCreds());
  if (!row) return { state: "none", changedAt: null, changedBy: null, envUsable };
  const author = row.updatedById
    ? await prisma.user.findUnique({
        where: { id: row.updatedById },
        select: { username: true },
      })
    : null;
  const publicKey = row.publicKey.trim();
  const privateKey = row.privateKey.trim();
  return {
    state:
      !publicKey || !privateKey
        ? "cleared"
        : vapidKeysMatch(publicKey, privateKey) || !envUsable
          ? "active"
          : "ignored",
    changedAt: row.updatedAt.toISOString(),
    changedBy: author?.username ?? null,
    envUsable,
  };
}

/**
 * Go back to the Vercel pair. The row is kept, emptied, so it still says who
 * did it and when. Saved devices stay: each re-subscribes on its next open.
 */
export async function clearWebPushVapidOverride(
  updatedById: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!usableEnvCreds()) {
    return {
      ok: false,
      error:
        "The Vercel environment has no matching key pair, so clearing would turn push off. Set both variables and redeploy first.",
    };
  }
  const { count } = await prisma.webPushVapidConfig.updateMany({
    where: { id: "default", OR: [{ publicKey: { not: "" } }, { privateKey: { not: "" } }] },
    data: { publicKey: "", privateKey: "", updatedById },
  });
  if (count === 0) return { ok: false, error: "There is no database override to clear." };
  resetWebPushVapidCache();
  return { ok: true };
}
