import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDateOnly } from "./calendar-date";
import {
  compareTasksByUrgency,
  displayTotal,
  formatTotalHover,
  urgencyLevel,
  urgencyParts,
} from "./urgency";
import type { TaskPriority } from "@/generated/prisma/client";

const NOW = new Date("2026-12-21T18:00:00.000Z");

function dueIn(days: number) {
  const day = new Date(Date.UTC(2026, 11, 21 + days));
  const key = day.toISOString().slice(0, 10);
  const parsed = parseDateOnly(key);
  assert.ok(parsed);
  return parsed;
}

function task(
  priority: TaskPriority,
  days: number | null,
  createdAt = "2026-12-01T00:00:00.000Z",
) {
  return {
    priority,
    dueDate: days === null ? null : dueIn(days),
    createdAt: new Date(createdAt),
  };
}

describe("urgency calibration", () => {
  it("keeps Base, Date, and Total separate for the QA cases", () => {
    const lowToday = urgencyParts("LOW", dueIn(0), NOW, "UTC");
    assert.deepEqual(lowToday, { base: 20, date: 90, total: 110 });
    assert.equal(displayTotal(lowToday.total), 100);

    const lowWeek = urgencyParts("LOW", dueIn(7), NOW, "UTC");
    assert.equal(lowWeek.base, 20);
    assert.equal(lowWeek.date, 38);
    assert.equal(lowWeek.total, 58);
    assert.equal(urgencyLevel(lowWeek.total), "medium");

    const minimalTomorrow = urgencyParts("MINIMAL", dueIn(1), NOW, "UTC");
    assert.deepEqual(minimalTomorrow, { base: 10, date: 81, total: 91 });
    assert.equal(displayTotal(minimalTomorrow.total), 91);

    const minimalOverdue = urgencyParts("MINIMAL", dueIn(-14), NOW, "UTC");
    assert.deepEqual(minimalOverdue, { base: 10, date: 90, total: 100 });
  });

  it("lets a near deadline raise the band, and keeps a distant Low task below Critical", () => {
    const minimalSoon = urgencyParts("MINIMAL", dueIn(2), NOW, "UTC");
    assert.ok(minimalSoon.date >= 70);
    assert.equal(urgencyLevel(minimalSoon.total), "critical");

    const lowDistant = urgencyParts("LOW", dueIn(14), NOW, "UTC");
    assert.ok(lowDistant.total < 80);
    assert.notEqual(urgencyLevel(lowDistant.total), "critical");

    const lowNoDate = urgencyParts("LOW", null, NOW, "UTC");
    assert.equal(lowNoDate.total, 20);
    assert.equal(urgencyLevel(lowNoDate.total), "low");
  });

  it("ranks a spread of priorities and due dates without a 100 cap", () => {
    const rows = [
      task("CRITICAL", -1),
      task("LOW", 0),
      task("MINIMAL", -14),
      task("MINIMAL", 1),
      task("CRITICAL", null),
      task("LOW", 7),
      task("MINIMAL", null),
    ];
    const ordered = [...rows].sort((a, b) =>
      compareTasksByUrgency(a, b, NOW, "UTC"),
    );
    assert.deepEqual(
      ordered.map((row) => `${row.priority}:${row.dueDate ? "dated" : "none"}:${urgencyParts(row.priority, row.dueDate, NOW, "UTC").total}`),
      [
        "CRITICAL:dated:163",
        "LOW:dated:110",
        "MINIMAL:dated:100",
        "MINIMAL:dated:91",
        "CRITICAL:none:80",
        "LOW:dated:58",
        "MINIMAL:none:10",
      ],
    );
  });

  it("explains Total as Base plus Date", () => {
    const parts = urgencyParts("LOW", dueIn(0), NOW, "UTC");
    assert.equal(
      formatTotalHover(parts.total, parts),
      "Total = Base + Date (shown capped at 100)",
    );
    assert.equal(displayTotal(parts.total), 100);
  });

  it("scores a Denver evening against the local day", () => {
    const denverEvening = new Date("2026-12-21T06:30:00.000Z"); // Dec 20, 11:30 PM MST
    const dueTomorrow = parseDateOnly("2026-12-21");
    assert.ok(dueTomorrow);
    const parts = urgencyParts("MINIMAL", dueTomorrow, denverEvening, "America/Denver");
    assert.equal(parts.date, 81);
    assert.equal(parts.total, 91);
  });
});
