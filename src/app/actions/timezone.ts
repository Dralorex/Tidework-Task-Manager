"use server";

import { cookies } from "next/headers";
import { requireUser } from "@/lib/auth";
import { isValidTimeZone } from "@/lib/calendar-date";
import { prisma } from "@/lib/db";
import { TIMEZONE_COOKIE } from "@/lib/user-timezone";

export async function saveTimeZoneAction(timeZone: string) {
  const user = await requireUser();
  const next = timeZone.trim();
  if (!isValidTimeZone(next)) return { ok: false as const };

  const store = await cookies();
  store.set(TIMEZONE_COOKIE, next, {
    httpOnly: false,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });

  const changed = user.timeZone !== next;
  if (changed) {
    await prisma.user.update({
      where: { id: user.id },
      data: { timeZone: next },
    });
  }
  return { ok: true as const, changed };
}
