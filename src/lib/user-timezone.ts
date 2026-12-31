import { cookies } from "next/headers";
import { isValidTimeZone } from "@/lib/calendar-date";

export const TIMEZONE_COOKIE = "rowgon_tz";

export async function readTimeZoneCookie() {
  const store = await cookies();
  const raw = store.get(TIMEZONE_COOKIE)?.value;
  if (!raw) return null;
  const timeZone = decodeURIComponent(raw);
  return isValidTimeZone(timeZone) ? timeZone : null;
}

export async function resolveUserTimeZone(stored?: string | null) {
  if (stored && isValidTimeZone(stored)) return stored;
  try {
    return (await readTimeZoneCookie()) ?? "UTC";
  } catch {
    // Cron jobs have no request cookies; fall back until the user opens the app.
    return "UTC";
  }
}
