import {
  addCalendarDays,
  dateOnlyKey,
  diffCalendarDays,
  parseDateOnly,
  zonedDayKey,
  zonedWallTimeToUtc,
} from "@/lib/calendar-date";

export type CalendarRecurrence = "daily" | "weekly" | "monthly";

export type CalendarSpanInput = {
  date: Date | string;
  endDate?: Date | string | null;
  allDay: boolean;
  startAt?: Date | string | null;
  endAt?: Date | string | null;
  recurrenceCadence?: string | null;
  recurrenceUntil?: Date | string | null;
};

export function parseRecurrenceCadence(
  raw: string | null | undefined,
): CalendarRecurrence | null {
  if (raw === "daily" || raw === "weekly" || raw === "monthly") return raw;
  return null;
}

export function eventStartDayKey(
  event: CalendarSpanInput,
  timeZone: string,
): string {
  if (!event.allDay && event.startAt) return zonedDayKey(event.startAt, timeZone);
  return dateOnlyKey(event.date);
}

export function eventEndDayKey(
  event: CalendarSpanInput,
  timeZone: string,
): string {
  if (event.endDate) return dateOnlyKey(event.endDate);
  if (!event.allDay && event.endAt) return zonedDayKey(event.endAt, timeZone);
  return eventStartDayKey(event, timeZone);
}

/** Inclusive calendar days covered by one occurrence. */
export function eventSpanDayKeys(
  event: CalendarSpanInput,
  timeZone: string,
): string[] {
  const start = eventStartDayKey(event, timeZone);
  const end = eventEndDayKey(event, timeZone);
  const span = Math.max(0, diffCalendarDays(end, start));
  const keys: string[] = [];
  for (let i = 0; i <= span; i++) keys.push(addCalendarDays(start, i));
  return keys;
}

function addMonthsToDayKey(dayKey: string, months: number) {
  const date = parseDateOnly(dayKey);
  if (!date) return dayKey;
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return dateOnlyKey(date);
}

function nextOccurrenceDay(
  dayKey: string,
  cadence: CalendarRecurrence,
): string {
  if (cadence === "daily") return addCalendarDays(dayKey, 1);
  if (cadence === "weekly") return addCalendarDays(dayKey, 7);
  return addMonthsToDayKey(dayKey, 1);
}

/**
 * Start-day keys for a series that overlap [rangeStart, rangeEnd].
 * Caps runaway series so a missing until-date cannot expand forever.
 */
export function occurrenceStartDays(
  event: CalendarSpanInput,
  timeZone: string,
  rangeStart: string,
  rangeEnd: string,
  limit = 400,
): string[] {
  const cadence = parseRecurrenceCadence(event.recurrenceCadence);
  const first = eventStartDayKey(event, timeZone);
  const until = event.recurrenceUntil
    ? dateOnlyKey(event.recurrenceUntil)
    : null;
  if (!cadence) {
    const end = eventEndDayKey(event, timeZone);
    if (end < rangeStart || first > rangeEnd) return [];
    return [first];
  }

  const starts: string[] = [];
  let cursor = first;
  let guard = 0;
  while (cursor <= rangeEnd && guard < limit) {
    guard += 1;
    if (until && cursor > until) break;
    const duration = Math.max(
      0,
      diffCalendarDays(eventEndDayKey(event, timeZone), first),
    );
    const occurrenceEnd = addCalendarDays(cursor, duration);
    if (occurrenceEnd >= rangeStart && cursor <= rangeEnd) {
      starts.push(cursor);
    }
    const next = nextOccurrenceDay(cursor, cadence);
    if (next <= cursor) break;
    cursor = next;
  }
  return starts;
}

export function shiftSpanByDays<T extends CalendarSpanInput>(
  event: T,
  deltaDays: number,
  timeZone: string,
): T {
  if (deltaDays === 0) return event;
  const start = eventStartDayKey(event, timeZone);
  const nextStart = addCalendarDays(start, deltaDays);
  const end = eventEndDayKey(event, timeZone);
  const nextEnd = addCalendarDays(end, deltaDays);
  const nextDate = parseDateOnly(nextStart);
  const nextEndDate =
    nextEnd === nextStart ? null : parseDateOnly(nextEnd);
  const startAt =
    !event.allDay && event.startAt
      ? shiftTimedInstant(event.startAt, nextStart, timeZone)
      : event.startAt ?? null;
  const endAt =
    !event.allDay && event.endAt
      ? shiftTimedInstant(event.endAt, nextEnd, timeZone)
      : event.endAt ?? null;
  return {
    ...event,
    date: nextDate ?? event.date,
    endDate: nextEndDate,
    startAt,
    endAt,
  };
}

function shiftTimedInstant(
  value: Date | string,
  toDay: string,
  timeZone: string,
) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(value instanceof Date ? value : new Date(value));
  return zonedWallTimeToUtc(toDay, clock, timeZone);
}

export function expandEventOccurrences<
  T extends CalendarSpanInput & { id: string },
>(
  event: T,
  timeZone: string,
  rangeStart: string,
  rangeEnd: string,
): Array<T & { seriesId: string }> {
  const first = eventStartDayKey(event, timeZone);
  const recurring = Boolean(parseRecurrenceCadence(event.recurrenceCadence));
  return occurrenceStartDays(event, timeZone, rangeStart, rangeEnd).map(
    (start) => {
      const shifted = shiftSpanByDays(
        event,
        diffCalendarDays(start, first),
        timeZone,
      );
      return {
        ...shifted,
        seriesId: event.id,
        id: recurring ? `${event.id}:${start}` : event.id,
      };
    },
  );
}

export function parseEventTimes(opts: {
  dateRaw: string;
  endDateRaw: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  timeZone: string;
}):
  | {
      ok: true;
      date: Date;
      endDate: Date | null;
      startAt: Date | null;
      endAt: Date | null;
    }
  | { ok: false; error: string } {
  const day = parseDateOnly(opts.dateRaw);
  if (!day) return { ok: false, error: "Invalid date." };

  const endDateRaw = opts.endDateRaw.trim() || opts.dateRaw;
  const endDay = parseDateOnly(endDateRaw);
  if (!endDay) return { ok: false, error: "Invalid end date." };
  if (endDateRaw < opts.dateRaw) {
    return { ok: false, error: "End date must be on or after the start date." };
  }

  if (opts.allDay) {
    return {
      ok: true,
      date: day,
      endDate: endDateRaw === opts.dateRaw ? null : endDay,
      startAt: null,
      endAt: null,
    };
  }

  if (!opts.startTime || !opts.endTime) {
    return {
      ok: false,
      error: "Set a start and end time, or mark all-day.",
    };
  }

  const startAt = zonedWallTimeToUtc(opts.dateRaw, opts.startTime, opts.timeZone);
  let endDayKey = endDateRaw;
  if (endDateRaw === opts.dateRaw && opts.endTime <= opts.startTime) {
    endDayKey = addCalendarDays(opts.dateRaw, 1);
  }
  const endAt = zonedWallTimeToUtc(endDayKey, opts.endTime, opts.timeZone);
  if (!startAt || !endAt || endAt <= startAt) {
    return { ok: false, error: "End time must be after start time." };
  }

  return {
    ok: true,
    date: day,
    endDate: endDayKey === opts.dateRaw ? null : parseDateOnly(endDayKey),
    startAt,
    endAt,
  };
}
