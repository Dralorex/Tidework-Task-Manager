import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addCalendarDays,
  dateOnlyKey,
  formatDateOnly,
  formatInstant,
  parseDateOnly,
  zonedDayKey,
  zonedWallTimeToUtc,
} from "./calendar-date";
import { digestDueBucket } from "./digest-days";
import { daysUntilDue } from "./urgency";

const DENVER = "America/Denver";

describe("date-only due dates", () => {
  it("keeps a Denver due date of tomorrow on the entered calendar day", () => {
    const stored = parseDateOnly("2026-12-21");
    assert.ok(stored);
    assert.equal(dateOnlyKey(stored), "2026-12-21");
    assert.equal(formatDateOnly(stored), "Dec 21, 2026");

    // Legacy rows were stored at UTC midnight. Display must still say Dec 21 in Denver.
    const legacy = new Date("2026-12-21T00:00:00.000Z");
    assert.equal(formatDateOnly(legacy), "Dec 21, 2026");
    assert.equal(dateOnlyKey(legacy), "2026-12-21");

    const denverMorning = new Date("2026-12-20T16:00:00.000Z"); // Dec 20, 9:00 AM MST
    assert.equal(zonedDayKey(denverMorning, DENVER), "2026-12-20");
    assert.equal(daysUntilDue(stored, denverMorning, DENVER), 1);
    assert.equal(daysUntilDue(legacy, denverMorning, DENVER), 1);
  });
});

describe("alert times", () => {
  it("shows an alert instant in America/Denver, not UTC", () => {
    const alertAt = new Date("2026-12-21T16:00:00.000Z"); // 9:00 AM MST
    const label = formatInstant(alertAt, DENVER);
    assert.match(label, /Dec 21/);
    assert.match(label, /09:00/);
    assert.doesNotMatch(label, /16:00/);
  });
});

describe("digest day boundaries", () => {
  it("counts a Denver overdue task on the local day", () => {
    const now = new Date("2026-12-21T16:00:00.000Z"); // Dec 21, 9:00 AM MST
    const today = zonedDayKey(now, DENVER);
    const weekEnd = addCalendarDays(today, 7);
    assert.equal(today, "2026-12-21");

    const buckets = [
      { dueDate: parseDateOnly("2026-12-20"), status: "CLAIMED" },
      { dueDate: parseDateOnly("2026-12-21"), status: "OPEN" },
      { dueDate: parseDateOnly("2026-12-22"), status: "CLAIMED" },
    ].map((task) =>
      digestDueBucket(task.dueDate, task.status, today, weekEnd),
    );
    assert.equal(buckets.filter((bucket) => bucket === "overdue").length, 1);
    assert.equal(buckets.filter((bucket) => bucket === "dueSoon").length, 2);

    // UTC has already rolled to Dec 22 while Denver is still Dec 21 evening.
    const denverEvening = new Date("2026-12-22T04:30:00.000Z");
    assert.equal(zonedDayKey(denverEvening, DENVER), "2026-12-21");
    const eveningBucket = digestDueBucket(
      parseDateOnly("2026-12-21"),
      "CLAIMED",
      zonedDayKey(denverEvening, DENVER),
      addCalendarDays(zonedDayKey(denverEvening, DENVER), 7),
    );
    assert.equal(eveningBucket === "overdue", false);
    assert.equal(eveningBucket, "dueSoon");
    assert.equal(daysUntilDue(parseDateOnly("2026-12-21"), denverEvening, DENVER), 0);
  });
});

describe("calendar wall time", () => {
  it("stores 9:00 AM Denver as 16:00 UTC", () => {
    const instant = zonedWallTimeToUtc("2026-12-21", "09:00", DENVER);
    assert.ok(instant);
    assert.equal(instant.toISOString(), "2026-12-21T16:00:00.000Z");
  });
});
