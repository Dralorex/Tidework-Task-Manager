import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canUndoCompleteTask,
  canUndoDeleteTask,
  CLEARED_COMPLETION_STATE,
  restoreCompletedStatus,
  spawnedInstanceSafeToRemove,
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

  it("blocks an editor with view and no review grant from undoing an approval", () => {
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

  it("lets a review-grant holder and an admin undo an approval", () => {
    assert.equal(
      canUndoCompleteTask({
        role: "EDITOR",
        canReviewGrant: true,
        completedById: "admin-1",
        userId: "editor-1",
        completedFromStatus: "IN_REVIEW",
      }),
      true,
    );
    assert.equal(
      canUndoCompleteTask({
        role: "ADMIN",
        canReviewGrant: false,
        completedById: "editor-1",
        userId: "admin-1",
        completedFromStatus: "IN_REVIEW",
      }),
      true,
    );
  });

  it("lets a solo member undo their own complete", () => {
    assert.equal(
      canUndoCompleteTask({
        role: "MEMBER",
        canReviewGrant: false,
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

  it("keeps a claimed or edited spawned instance", () => {
    const createdAt = new Date("2026-12-22T17:00:00Z");
    assert.equal(
      spawnedInstanceSafeToRemove({
        assigneeId: null,
        status: "OPEN",
        createdAt,
        updatedAt: createdAt,
      }),
      true,
    );
    assert.equal(
      spawnedInstanceSafeToRemove({
        assigneeId: "claimer",
        status: "CLAIMED",
        createdAt,
        updatedAt: createdAt,
      }),
      false,
    );
    assert.equal(
      spawnedInstanceSafeToRemove({
        assigneeId: null,
        status: "OPEN",
        createdAt,
        updatedAt: new Date(createdAt.getTime() + 5_000),
      }),
      false,
    );
    assert.equal(
      spawnedInstanceSafeToRemove({
        assigneeId: null,
        status: "OPEN",
        createdAt,
        updatedAt: new Date(createdAt.getTime() + 500),
      }),
      false,
    );
  });

  it("lets the deleter undo their own delete within the window", () => {
    assert.equal(
      canUndoDeleteTask({
        canFolderAdmin: false,
        deletedById: "deleter",
        userId: "deleter",
      }),
      true,
    );
    assert.equal(
      canUndoDeleteTask({
        canFolderAdmin: false,
        deletedById: "deleter",
        userId: "other",
      }),
      false,
    );
  });

  it("retires an untouched spawn on reopen and send-back", () => {
    const createdAt = new Date("2026-12-22T17:00:00Z");
    assert.equal(
      spawnedInstanceSafeToRemove({
        assigneeId: null,
        status: "OPEN",
        createdAt,
        updatedAt: createdAt,
      }),
      true,
    );
    assert.equal(
      restoreCompletedStatus({
        completedFromStatus: "CLAIMED",
        assigneeId: "claimer",
      }),
      "CLAIMED",
    );
    assert.deepEqual(CLEARED_COMPLETION_STATE, {
      completedAt: null,
      completedFromStatus: null,
      completedById: null,
      completedSpawnedTaskId: null,
    });
  });
});
