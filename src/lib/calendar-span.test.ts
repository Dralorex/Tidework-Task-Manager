import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDateOnly } from "./calendar-date";
import {
  eventSpanDayKeys,
  expandEventOccurrences,
  occurrenceStartDays,
  parseEventTimes,
  shiftSpanByDays,
} from "./calendar-span";

const DENVER = "America/Denver";

describe("calendar span", () => {
  it("keeps a cross-midnight event and stores the next end day", () => {
    const parsed = parseEventTimes({
      dateRaw: "2026-12-21",
      endDateRaw: "",
      allDay: false,
      startTime: "22:00",
      endTime: "02:00",
      timeZone: DENVER,
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.startAt?.toISOString(), "2026-12-22T05:00:00.000Z");
    assert.equal(parsed.endAt?.toISOString(), "2026-12-22T09:00:00.000Z");
    assert.equal(parsed.endDate?.toISOString(), parseDateOnly("2026-12-22")?.toISOString());
  });

  it("spans every day of a multi-day event", () => {
    const keys = eventSpanDayKeys(
      {
        date: parseDateOnly("2026-12-21")!,
        endDate: parseDateOnly("2026-12-23")!,
        allDay: true,
      },
      DENVER,
    );
    assert.deepEqual(keys, ["2026-12-21", "2026-12-22", "2026-12-23"]);
  });

  it("repeats a weekly event inside the visible range", () => {
    const starts = occurrenceStartDays(
      {
        date: parseDateOnly("2026-12-21")!,
        allDay: true,
        recurrenceCadence: "weekly",
        recurrenceUntil: parseDateOnly("2027-01-11"),
      },
      DENVER,
      "2026-12-20",
      "2027-01-05",
    );
    assert.deepEqual(starts, ["2026-12-21", "2026-12-28", "2027-01-04"]);
  });

  it("moves an overnight event without collapsing the end onto the start day", () => {
    const parsed = parseEventTimes({
      dateRaw: "2026-12-21",
      endDateRaw: "",
      allDay: false,
      startTime: "22:00",
      endTime: "02:00",
      timeZone: DENVER,
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const moved = shiftSpanByDays(
      {
        date: parsed.date,
        endDate: parsed.endDate,
        allDay: false,
        startAt: parsed.startAt,
        endAt: parsed.endAt,
      },
      2,
      DENVER,
    );
    assert.equal(
      eventSpanDayKeys(moved, DENVER).join(","),
      "2026-12-23,2026-12-24",
    );
  });

  it("expands a weekly series into dated occurrence ids", () => {
    const rows = expandEventOccurrences(
      {
        id: "series-1",
        date: parseDateOnly("2026-12-21")!,
        allDay: true,
        recurrenceCadence: "weekly",
      },
      DENVER,
      "2026-12-21",
      "2026-12-28",
    );
    assert.deepEqual(
      rows.map((row) => row.id),
      ["series-1:2026-12-21", "series-1:2026-12-28"],
    );
  });
});
