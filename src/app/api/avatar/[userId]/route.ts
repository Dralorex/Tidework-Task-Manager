import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { getObjectBytes, isR2Configured } from "@/lib/r2";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ userId: string }> },
) {
  if (!isR2Configured()) {
    return NextResponse.json({ error: "Storage unavailable." }, { status: 503 });
  }

  const { userId } = await context.params;
  if (!userId) {
    return NextResponse.json({ error: "Missing user." }, { status: 400 });
  }

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      avatarKey: true,
      avatarStatus: true,
      deletedAt: true,
    },
  });

  if (!target || target.deletedAt || !target.avatarKey) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const viewer = await getCurrentUser();
  const canSeePending =
    viewer &&
    (viewer.id === target.id || isPlatformAdmin(viewer));

  if (target.avatarStatus !== "approved" && !canSeePending) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  try {
    const bytes = await getObjectBytes(target.avatarKey);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Unavailable." }, { status: 502 });
  }
}
