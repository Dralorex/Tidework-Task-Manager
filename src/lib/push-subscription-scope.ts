import type { Prisma } from "@/generated/prisma/client";

/**
 * Subscriptions that may be sent to: the sign-in that enabled each is still
 * running. A row from before sign-ins were recorded needs its account to have
 * any running one.
 */
export function liveSubscriptions(now = new Date()): Prisma.WebPushSubscriptionWhereInput {
  return {
    OR: [
      { session: { expiresAt: { gt: now } } },
      { sessionId: null, user: { sessions: { some: { expiresAt: { gt: now } } } } },
    ],
  };
}

/**
 * Which of an account's rows are this device's, when the browser can't name its
 * address: those its sign-in saved and, if the browser still allows alerts,
 * unrecorded ones saved by the same browser.
 */
export function thisDeviceRows(opts: {
  userId: string;
  sessionId: string | null;
  userAgent: string | null;
  legacy: boolean;
}): Prisma.WebPushSubscriptionWhereInput {
  const matches: Prisma.WebPushSubscriptionWhereInput[] = [];
  if (opts.sessionId) matches.push({ sessionId: opts.sessionId });
  if (opts.legacy && opts.userAgent) {
    matches.push({ sessionId: null, userAgent: opts.userAgent });
  }
  return { userId: opts.userId, OR: matches };
}

/** Stored the same way everywhere, so rows can be compared. */
export function deviceUserAgent(header: string | null) {
  return header?.slice(0, 240) ?? null;
}
