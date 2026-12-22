import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canUndoCompleteTask,
  canUndoDeleteTask,
  restoreCompletedStatus,
} from "./task-undo";

describe("undo complete and delete", () => {
  it("blocks an editor with only view from undoing an approval", () => {
    assert.equal(
      canUndoCompleteTask({
        role: "EDITOR",
        canReviewGrant: false,
        completedById: "admin-1",
        userId: "editor-1",
        completedFromStatus: "IN_REVIEW",
      }),
      false,
    );
  });

  it("lets a solo member undo their own complete", () => {
    assert.equal(
      canUndoCompleteTask({
        role: "MEMBER",
        canReviewGrant: true,
        completedById: "solo",
        userId: "solo",
        completedFromStatus: "CLAIMED",
      }),
      true,
    );
  });

  it("restores a reviewed task to review instead of inferring from comments", () => {
    assert.equal(
      restoreCompletedStatus({
        completedFromStatus: "IN_REVIEW",
        assigneeId: "claimer",
      }),
      "IN_REVIEW",
    );
    assert.equal(
      restoreCompletedStatus({
        completedFromStatus: "CLAIMED",
        assigneeId: "claimer",
      }),
      "CLAIMED",
    );
  });

  it("lets whoever could delete undo within the window", () => {
    assert.equal(canUndoDeleteTask({ canFolderAdmin: true }), true);
    assert.equal(canUndoDeleteTask({ canFolderAdmin: false }), false);
  });
});
