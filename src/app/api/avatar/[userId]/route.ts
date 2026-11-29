import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { isR2Configured, presignDownload } from "@/lib/r2";

function signedAvatarUrl(key: string) {
  return unstable_cache(
    async () => {
      const { url } = await presignDownload(key);
      return url;
    },
    ["avatar-url", key],
    { revalidate: 240 },
  )();
}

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
    const url = await signedAvatarUrl(target.avatarKey);
    const response = NextResponse.redirect(url, { status: 302 });
    response.headers.set("Cache-Control", "private, max-age=180");
    return response;
  } catch {
    return NextResponse.json({ error: "Unavailable." }, { status: 502 });
  }
}
