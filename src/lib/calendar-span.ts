import {
  addCalendarDays,
  dateOnlyKey,
  diffCalendarDays,
  parseDateOnly,
  shiftInstantToDay,
  zonedDayKey,
  zonedWallTimeToUtc,
} from "@/lib/calendar-date";

export type CalendarRecurrence = "daily" | "weekly" | "monthly";

export const EVENT_TITLE_MAX = 120;
export const EVENT_DESCRIPTION_MAX = 2000;
export const EVENT_SPAN_MAX_DAYS = 31;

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
  const span = Math.min(
    EVENT_SPAN_MAX_DAYS - 1,
    Math.max(0, diffCalendarDays(end, start)),
  );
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

function occurrenceDayFromStart(
  first: string,
  cadence: CalendarRecurrence,
  index: number,
): string {
  if (cadence === "daily") return addCalendarDays(first, index);
  if (cadence === "weekly") return addCalendarDays(first, index * 7);
  return addMonthsToDayKey(first, index);
}

function startIndexNearRange(
  first: string,
  cadence: CalendarRecurrence,
  rangeStart: string,
  duration: number,
): number {
  if (first >= rangeStart) return 0;
  const daysBefore = Math.max(0, diffCalendarDays(rangeStart, first) - duration);
  if (cadence === "daily") return daysBefore;
  if (cadence === "weekly") return Math.floor(daysBefore / 7);
  const firstDate = parseDateOnly(first);
  const rangeDate = parseDateOnly(rangeStart);
  if (!firstDate || !rangeDate) return 0;
  const months =
    (rangeDate.getUTCFullYear() - firstDate.getUTCFullYear()) * 12 +
    (rangeDate.getUTCMonth() - firstDate.getUTCMonth());
  return Math.max(0, months - 1);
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

  const duration = Math.min(
    EVENT_SPAN_MAX_DAYS - 1,
    Math.max(0, diffCalendarDays(eventEndDayKey(event, timeZone), first)),
  );
  const starts: string[] = [];
  let index = startIndexNearRange(first, cadence, rangeStart, duration);
  let guard = 0;
  while (guard < limit) {
    guard += 1;
    const cursor = occurrenceDayFromStart(first, cadence, index);
    if (cursor > rangeEnd) break;
    if (until && cursor > until) break;
    const occurrenceEnd = addCalendarDays(cursor, duration);
    if (occurrenceEnd >= rangeStart && cursor <= rangeEnd) {
      starts.push(cursor);
    }
    const next = occurrenceDayFromStart(first, cadence, index + 1);
    if (next <= cursor) break;
    index += 1;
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
      ? shiftInstantToDay(event.startAt, nextStart, timeZone)
      : event.startAt ?? null;
  const endAt =
    !event.allDay && event.endAt
      ? shiftInstantToDay(event.endAt, nextEnd, timeZone)
      : event.endAt ?? null;
  return {
    ...event,
    date: nextDate ?? event.date,
    endDate: nextEndDate,
    startAt,
    endAt,
  };
}

/** Move a series by the same day delta as dragging one occurrence. */
export function seriesStartAfterOccurrenceDrag(opts: {
  seriesStart: string;
  occurrenceStart: string;
  toDay: string;
}): string {
  return addCalendarDays(
    opts.seriesStart,
    diffCalendarDays(opts.toDay, opts.occurrenceStart),
  );
}

/** Recurring series drags apply only after the user confirms. */
export function seriesDragApplies(opts: {
  recurring: boolean;
  confirmed: boolean;
}): boolean {
  if (!opts.recurring) return true;
  return opts.confirmed;
}

/** Confirm a series drag, then run the real move. Cancel writes nothing. */
export async function commitCalendarSeriesDrag<T>(opts: {
  recurring: boolean;
  confirm: () => boolean;
  apply: () => Promise<T>;
}): Promise<{ applied: false } | { applied: true; value: T }> {
  const confirmed = opts.recurring ? opts.confirm() : true;
  if (!seriesDragApplies({ recurring: opts.recurring, confirmed })) {
    return { applied: false };
  }
  return { applied: true, value: await opts.apply() };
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
  if (diffCalendarDays(endDateRaw, opts.dateRaw) + 1 > EVENT_SPAN_MAX_DAYS) {
    return {
      ok: false,
      error: `Events can span at most ${EVENT_SPAN_MAX_DAYS} days.`,
    };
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
