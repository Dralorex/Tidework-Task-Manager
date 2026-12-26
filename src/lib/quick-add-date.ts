import { addCalendarDays, parseDateOnly } from "@/lib/calendar-date";

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const TIME = String.raw`(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))?`;
const LEAD = String.raw`(?:\s+(?:on|by|due))?`;

function weekdayIndex(name: string) {
  return WEEKDAYS.indexOf(name as (typeof WEEKDAYS)[number]);
}

function nextWeekday(todayKey: string, weekday: number, forceNextWeek: boolean) {
  const today = parseDateOnly(todayKey);
  if (!today) return null;
  const current = today.getUTCDay();
  let delta = (weekday - current + 7) % 7;
  if (forceNextWeek) delta = delta === 0 ? 7 : delta + 7;
  return addCalendarDays(todayKey, delta);
}

function monthDayKey(todayKey: string, month: number, day: number, year?: number) {
  const today = parseDateOnly(todayKey);
  if (!today) return null;
  const resolvedYear = year ?? today.getUTCFullYear();
  const key = `${resolvedYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!parseDateOnly(key)) return null;
  if (year == null && key < todayKey) {
    const next = `${resolvedYear + 1}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return parseDateOnly(next) ? next : null;
  }
  return key;
}

function cleanName(raw: string, matched: string) {
  const name = raw.slice(0, raw.length - matched.length).replace(/[\s,–-]+$/, "").trim();
  return name || raw.trim();
}

/** Pull a trailing date phrase out of a quick-add task name. Times are recognized and dropped because due dates are calendar days. */
export function parseQuickAddDate(rawName: string, todayKey: string) {
  const name = rawName.trim();
  const lower = name.toLowerCase();

  const relative = new RegExp(
    `${LEAD}\\s+(today|tonight|tomorrow)${TIME}$`,
    "i",
  ).exec(lower);
  if (relative) {
    const word = relative[1];
    const dueKey = word === "tomorrow" ? addCalendarDays(todayKey, 1) : todayKey;
    return { name: cleanName(name, name.slice(relative.index)), dueKey };
  }

  const inDays = new RegExp(`${LEAD}\\s+in\\s+(\\d+)\\s+days?${TIME}$`, "i").exec(lower);
  if (inDays) {
    const days = Number(inDays[1]);
    if (days >= 0 && days <= 366) {
      return {
        name: cleanName(name, name.slice(inDays.index)),
        dueKey: addCalendarDays(todayKey, days),
      };
    }
  }

  const weekday = new RegExp(
    `${LEAD}\\s+(next\\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)${TIME}$`,
    "i",
  ).exec(lower);
  if (weekday) {
    const dueKey = nextWeekday(
      todayKey,
      weekdayIndex(weekday[2].toLowerCase()),
      Boolean(weekday[1]),
    );
    if (dueKey) {
      return { name: cleanName(name, name.slice(weekday.index)), dueKey };
    }
  }

  const monthName = new RegExp(
    `${LEAD}\\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\s+(\\d{1,2})(?:st|nd|rd|th)?${TIME}$`,
    "i",
  ).exec(lower);
  if (monthName) {
    const month = MONTHS[monthName[1].toLowerCase()];
    const dueKey = month ? monthDayKey(todayKey, month, Number(monthName[2])) : null;
    if (dueKey) {
      return { name: cleanName(name, name.slice(monthName.index)), dueKey };
    }
  }

  const numeric = new RegExp(
    `${LEAD}\\s+(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?${TIME}$`,
    "i",
  ).exec(lower);
  if (numeric) {
    const month = Number(numeric[1]);
    const day = Number(numeric[2]);
    const yearRaw = numeric[3];
    const year = yearRaw
      ? yearRaw.length === 2
        ? 2000 + Number(yearRaw)
        : Number(yearRaw)
      : undefined;
    const dueKey = monthDayKey(todayKey, month, day, year);
    if (dueKey) {
      return { name: cleanName(name, name.slice(numeric.index)), dueKey };
    }
  }

  return { name, dueKey: null as string | null };
}
