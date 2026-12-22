import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseDateOnly } from "./calendar-date";
import { countDigestBuckets } from "./digest-days";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("prompt 16 calendar, digest, alerts, and search", () => {
  it("keeps month day clicks on the calendar and adds week, day, and agenda", () => {
    const board = read("src/app/components/calendar-board.tsx");
    assert.match(board, /CALENDAR_VIEWS/);
    assert.match(board, /"week"/);
    assert.match(board, /"day"/);
    assert.match(board, /"agenda"/);
    assert.match(board, /function focusDay/);
    assert.doesNotMatch(board, /updateUrl\(\{ view: "list" \}\)/);
    assert.match(board, /Task due dates/);
    assert.match(board, /Personal shows your events/);
    assert.match(board, /chipLabel/);
    assert.match(board, /min-w-0 max-w-full/);
    assert.match(board, /preventDefault/);
    assert.match(board, /This event ends the next day/);
  });

  it("stores overnight, multi-day, and repeating events", () => {
    const schema = read("prisma/schema.prisma");
    assert.match(schema, /endDate/);
    assert.match(schema, /recurrenceCadence/);
    const actions = read("src/app/actions/calendar.ts");
    assert.match(actions, /parseEventTimes/);
    assert.match(actions, /recurrenceCadence/);
    assert.match(actions, /shiftSpanByDays/);
  });

  it("counts visible overdue work and claimed tasks on the digest", () => {
    const digest = read("src/lib/weekly-digest.ts");
    assert.match(digest, /status: \{ not: "DONE" \}/);
    assert.match(digest, /filterTasksByFolderView/);
    assert.doesNotMatch(digest, /assigneeId: userId/);
    const counts = countDigestBuckets(
      [
        { dueDate: parseDateOnly("2026-12-20"), status: "OPEN" },
        { dueDate: parseDateOnly("2026-12-22"), status: "CLAIMED" },
      ],
      "2026-12-21",
      "2026-12-28",
    );
    assert.equal(counts.overdue, 1);
    assert.equal(counts.dueSoon, 1);
  });

  it("adds mark all read and searches notes plus checklist", () => {
    const alerts = read("src/app/app/notifications/page.tsx");
    assert.match(alerts, /MarkAllReadButton/);
    const search = read("src/lib/task-search.ts");
    assert.match(search, /checklistItems/);
    assert.match(search, /completionComment/);
    const workspace = read("src/app/app/w/[workspaceId]/page.tsx");
    assert.match(workspace, /Search name, notes, checklist/);
    assert.match(workspace, /checklistItems/);
  });
});
