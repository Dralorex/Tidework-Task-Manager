import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseQuickAddDate } from "./quick-add-date";

const SUNDAY = "2026-12-20";

describe("quick-add dates", () => {
  it("reads a weekday and time from the end of the task name", () => {
    assert.deepEqual(parseQuickAddDate("pay rent Friday 9am", SUNDAY), {
      name: "pay rent",
      dueKey: "2026-12-25",
    });
  });

  it("uses today and tomorrow in the user's calendar", () => {
    assert.deepEqual(parseQuickAddDate("file taxes tomorrow", SUNDAY), {
      name: "file taxes",
      dueKey: "2026-12-21",
    });
    assert.deepEqual(parseQuickAddDate("call mom today", SUNDAY), {
      name: "call mom",
      dueKey: "2026-12-20",
    });
  });

  it("leaves a name alone when it has no trailing date", () => {
    assert.deepEqual(parseQuickAddDate("Friday meeting notes", SUNDAY), {
      name: "Friday meeting notes",
      dueKey: null,
    });
  });

  it("rolls a past month day into next year", () => {
    assert.deepEqual(parseQuickAddDate("renew lease Jan 5", SUNDAY), {
      name: "renew lease",
      dueKey: "2027-01-05",
    });
  });
});
