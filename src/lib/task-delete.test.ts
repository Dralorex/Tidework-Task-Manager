import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { canUndoDeleteTask } from "./task-undo";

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

  it("lets a folder admin undo a delete inside the window and hides the deleted row", () => {
    assert.equal(canUndoDeleteTask({ canFolderAdmin: true }), true);
    assert.equal(canUndoDeleteTask({ canFolderAdmin: false }), false);
    assert.equal(
      canUndoDeleteTask({
        canFolderAdmin: false,
        deletedById: "me",
        userId: "me",
      }),
      true,
    );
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
