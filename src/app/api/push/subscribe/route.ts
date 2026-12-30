import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isWebPushConfigured } from "@/lib/web-push-server";
import {
  isPushServiceUrl,
  MAX_PUSH_DEVICES,
  validPushKeys,
} from "@/lib/push-subscription-rules";

export const dynamic = "force-dynamic";

type Body = {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
  /** A background refresh: it may not move a device between accounts. */
  sync?: boolean;
  /** With sync: the account this browser remembers subscribing for. */
  owner?: string;
  /** The subscription this one replaces. */
  oldEndpoint?: string;
};

function refuse(status: number, error: string, extra: object = {}) {
  return NextResponse.json({ ok: false, error, ...extra }, { status });
}

export async function POST(request: Request) {
  if (!(await isWebPushConfigured())) {
    return refuse(503, "Web push isn’t configured (missing or mismatched VAPID keys).");
  }

  const user = await getCurrentUser();
  if (!user) return refuse(401, "Unauthorized.");

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return refuse(400, "Invalid JSON.");
  }

  const endpoint = String(body?.endpoint ?? "").trim();
  const p256dh = String(body?.keys?.p256dh ?? "").trim();
  const auth = String(body?.keys?.auth ?? "").trim();
  if (!endpoint || !p256dh || !auth) return refuse(400, "Missing subscription fields.");
  if (!isPushServiceUrl(endpoint)) {
    return refuse(400, "That push address isn’t from a supported browser push service.");
  }
  if (!validPushKeys(p256dh, auth)) {
    return refuse(400, "Those subscription keys aren’t valid.");
  }

  const userAgent = request.headers.get("user-agent")?.slice(0, 240) ?? null;
  const oldEndpoint = String(body.oldEndpoint ?? "").trim();
  const sync = body.sync === true;

  return prisma.$transaction(async (tx) => {
    // One account's saves line up, so the device cap holds.
    await tx.$executeRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
    const owner = (address: string) =>
      tx.webPushSubscription.findUnique({
        where: { endpoint: address },
        select: { userId: true },
      });
    const existing = await owner(endpoint);
    const old = oldEndpoint && oldEndpoint !== endpoint ? await owner(oldEndpoint) : null;

    if (sync) {
      if (existing && existing.userId !== user.id) {
        return refuse(409, "This device is subscribed to another account.", {
          ownedByOther: true,
        });
      }
      const wasMine = old ? old.userId === user.id : body.owner === user.id;
      if (!existing && !wasMine) {
        return refuse(409, "This device’s earlier subscription isn’t on this account.");
      }
    }

    // Only the person turning it on by hand may retire another account's row.
    const replaced = old && (!sync || old.userId === user.id) ? oldEndpoint : null;
    if (existing?.userId !== user.id) {
      const saved = await tx.webPushSubscription.count({
        where: { userId: user.id, ...(replaced && { endpoint: { not: replaced } }) },
      });
      if (saved >= MAX_PUSH_DEVICES) {
        return refuse(
          409,
          `This account already has ${MAX_PUSH_DEVICES} devices with notifications. Turn one off, or send a test notification to clear dead ones.`,
        );
      }
    }
    if (replaced) {
      await tx.webPushSubscription.deleteMany({ where: { endpoint: replaced } });
    }
    await tx.webPushSubscription.upsert({
      where: { endpoint },
      create: { userId: user.id, endpoint, p256dh, auth, userAgent },
      update: { userId: user.id, p256dh, auth, userAgent },
    });

    const transferred =
      !sync &&
      [existing, replaced ? old : null].some((row) => row && row.userId !== user.id);
    return NextResponse.json({ ok: true, userId: user.id, transferred });
  });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  let endpoint = "";
  try {
    const body = (await request.json()) as { endpoint?: string };
    endpoint = String(body.endpoint ?? "").trim();
  } catch {
    /* handled below */
  }
  // Without an endpoint this would remove every phone the person uses.
  if (!endpoint) {
    return NextResponse.json({ ok: false, error: "Missing endpoint." }, { status: 400 });
  }

  await prisma.webPushSubscription.deleteMany({
    where: { userId: user.id, endpoint },
  });

  return NextResponse.json({ ok: true });
}
