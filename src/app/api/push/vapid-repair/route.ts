import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { pushKeyWriteDenied } from "@/lib/web-push-admin";
import {
  rotateWebPushVapidConfig,
  saveWebPushVapidConfig,
} from "@/lib/web-push-server";

export const dynamic = "force-dynamic";

/**
 * Admin-only push key repair. A normal user must be rejected here even if
 * they skip the Settings form and call this route directly.
 * Responses never include the private key.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  const denied = pushKeyWriteDenied(user);
  if (denied || !user) {
    return NextResponse.json(
      { ok: false, error: denied?.error ?? "Sign in required." },
      { status: denied?.status ?? 401 },
    );
  }

  let body: {
    rotate?: boolean;
    publicKey?: string;
    privateKey?: string;
    subject?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  if (body.rotate === true) {
    const rotated = await rotateWebPushVapidConfig(user.id);
    if (!rotated.ok) {
      return NextResponse.json({ ok: false, error: rotated.error }, { status: 500 });
    }
    return NextResponse.json({
      ok: true,
      publicKey: rotated.publicKey,
      subscriptionsCleared: rotated.subscriptionsCleared,
    });
  }

  const saved = await saveWebPushVapidConfig({
    publicKey: String(body.publicKey ?? ""),
    privateKey: String(body.privateKey ?? ""),
    subject: body.subject,
    updatedById: user.id,
  });
  if (!saved.ok) {
    return NextResponse.json({ ok: false, error: saved.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
