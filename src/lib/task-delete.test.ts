import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("task delete path", () => {
  it("asks for confirmation in the task menu before deleting", () => {
    const row = read("src/app/components/workspace-task-row.tsx");
    assert.match(row, /setPanel\("confirmDelete"\)/);
    assert.match(row, /Delete task “\{task\.name\}”\?/);
    assert.doesNotMatch(row, /confirmDelete\(/);
  });

  it("soft-deletes, checks editor and folder access, and offers a short undo", () => {
    const actions = read("src/app/actions/tasks.ts");
    const deleteFn = actions.slice(actions.indexOf("export async function deleteTaskAction"));
    const undoFn = actions.slice(actions.indexOf("export async function undoDeleteTaskAction"));
    assert.match(deleteFn, /canEditContent\(membership\.role\)/);
    assert.match(deleteFn, /requireTaskFolderAccess/);
    assert.match(deleteFn, /deletedAt: new Date\(\)/);
    assert.doesNotMatch(
      deleteFn.slice(0, deleteFn.indexOf("export async function undoDeleteTaskAction")),
      /prisma\.task\.delete\(/,
    );
    assert.match(undoFn, /deletedAt: null/);
    assert.match(undoFn, /15_000/);

    const list = read("src/app/components/workspace-task-list.tsx");
    assert.match(list, /rowgon-task-deleted/);
    assert.match(list, /Undo/);
    assert.match(list, /10000/);
    assert.match(list, /Skip/);
    assert.match(list, /rowgon-undo-countdown/);
    const undoComplete = actions.slice(
      actions.indexOf("export async function undoCompleteTaskAction"),
    );
    assert.match(undoComplete, /15_000/);
    assert.match(list, /rowgon-task-completed/);
    assert.match(list, /undoCompleteTaskAction/);
  });

  it("hides soft-deleted tasks from workspace, calendar, and chat views", () => {
    const workspace = read("src/app/app/w/[workspaceId]/page.tsx");
    assert.match(workspace, /id: focusTaskId, workspaceId, deletedAt: null/);
    const calendar = read("src/lib/calendar-tasks.ts");
    assert.match(calendar, /deletedAt: null/);
    const chat = read("src/app/app/chat/page.tsx");
    assert.match(chat, /id: \{ in: linkedTaskIds \}, deletedAt: null/);
  });
});
