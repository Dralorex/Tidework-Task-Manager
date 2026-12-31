import { NextResponse } from "next/server";
import { getCurrentSessionId, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { deviceUserAgent, thisDeviceRows } from "@/lib/push-subscription-scope";
import { getWebPushVapidStatus } from "@/lib/web-push-server";

export const dynamic = "force-dynamic";

/**
 * Server-side push health for Settings.
 * Browser "on" ≠ saved subscription — this is the source of truth for sends.
 */
export async function GET(request?: Request) {
  const vapid = await getWebPushVapidStatus();
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({
      configured: vapid.configured,
      pairValid: vapid.pairValid,
      source: vapid.source,
      publicKeyPrefix: vapid.publicKeyPrefix,
      authenticated: false,
      subscriptionCount: 0,
    });
  }

  const subscriptionCount = await prisma.webPushSubscription.count({
    where: { userId: user.id },
  });

  const sessionId = await getCurrentSessionId();
  const userAgent = deviceUserAgent(request?.headers.get("user-agent") ?? null);
  const onThisDevice =
    sessionId || userAgent
      ? await prisma.webPushSubscription.count({
          where: thisDeviceRows({ userId: user.id, sessionId, userAgent, legacy: true }),
        })
      : 0;

  return NextResponse.json({
    onThisDevice,
    configured: vapid.configured,
    pairValid: vapid.pairValid,
    source: vapid.source,
    publicKeyPrefix: vapid.publicKeyPrefix,
    authenticated: true,
    subscriptionCount,
  });
}

/** Whose is this browser's push address? Says only mine, another's, or nobody's. */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  let endpoint = "";
  try {
    endpoint = String(((await request.json()) as { endpoint?: string }).endpoint ?? "").trim();
  } catch {
    /* no address: nobody's */
  }
  const row = endpoint
    ? await prisma.webPushSubscription.findUnique({
        where: { endpoint },
        select: { userId: true },
      })
    : null;
  const state = !row ? "none" : row.userId === user.id ? "mine" : "other";
  return NextResponse.json({ userId: user.id, state });
}
