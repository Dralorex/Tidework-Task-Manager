const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_HM = /^(\d{2}):(\d{2})$/;

export function isDateOnly(raw: string) {
  return DATE_ONLY.test(raw.trim());
}

/** Store a date-only value at UTC noon so the calendar day stays stable. */
export function parseDateOnly(raw: string): Date | null {
  const match = DATE_ONLY.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function asDate(value: Date | string) {
  return value instanceof Date ? value : new Date(value);
}

/** Calendar day of a date-only value. Uses UTC so west-of-UTC zones do not slip back a day. */
export function dateOnlyKey(value: Date | string) {
  const date = asDate(value);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDateOnly(
  value: Date | string,
  style: "long" | "short" | "input" = "long",
) {
  const key = dateOnlyKey(value);
  if (style === "input") return key;
  const [year, month, day] = key.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: style === "short" ? "short" : "short",
    day: "numeric",
    ...(style === "long" ? { year: "numeric" } : {}),
  }).format(utc);
}

export function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function zonedParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

export function zonedDayKey(instant: Date | string, timeZone: string) {
  const parts = zonedParts(asDate(instant), timeZone);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${parts.year}-${month}-${day}`;
}

export function localDayKey(instant: Date | string) {
  const date = asDate(instant);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function diffCalendarDays(laterKey: string, earlierKey: string) {
  const later = parseDateOnly(laterKey);
  const earlier = parseDateOnly(earlierKey);
  if (!later || !earlier) return 0;
  return Math.round((later.getTime() - earlier.getTime()) / 86_400_000);
}

export function addCalendarDays(dayKey: string, days: number) {
  const date = parseDateOnly(dayKey);
  if (!date) return dayKey;
  date.setUTCDate(date.getUTCDate() + days);
  return dateOnlyKey(date);
}

/** UTC instant at the start of a calendar day, used as an exclusive overdue cutoff. */
export function utcStartOfDay(dayKey: string) {
  const date = parseDateOnly(dayKey);
  if (!date) return new Date(NaN);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function formatClock(value: Date | string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(asDate(value));
}

/** Keep the wall-clock time and move an instant onto another calendar day. */
export function shiftInstantToDay(
  value: Date | string,
  toDay: string,
  timeZone: string,
) {
  return zonedWallTimeToUtc(toDay, formatClock(value, timeZone), timeZone);
}

export function formatInstant(
  value: Date | string,
  timeZone: string,
  style: "alert" | "history" = "alert",
) {
  const date = asDate(value);
  if (style === "history") {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** Interpret a wall-clock date and time in `timeZone` and return the UTC instant. */
export function zonedWallTimeToUtc(dateKey: string, timeHm: string, timeZone: string) {
  const dateMatch = DATE_ONLY.exec(dateKey.trim());
  const timeMatch = TIME_HM.exec(timeHm.trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (hour > 23 || minute > 59) return null;

  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 3; i++) {
    const parts = zonedParts(new Date(utc), timeZone);
    const asUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      0,
    );
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    utc += wanted - asUtc;
  }
  const result = new Date(utc);
  return Number.isNaN(result.getTime()) ? null : result;
}
