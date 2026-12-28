import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  notificationNeedsTaskCopyCheck,
  notificationShowsTaskCopy,
} from "./notification-task-copy";

describe("notification task copy", () => {
  it("hides title and body when folder access fails even if meta has a folder id", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: "task-1",
        task: { deletedAt: null, folderId: "secret" },
        canSeeFolder: false,
      }),
      false,
    );
  });

  it("hides title and body when the task was deleted", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: "task-1",
        task: { deletedAt: new Date(), folderId: "open" },
        canSeeFolder: true,
      }),
      false,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: "task-1",
        task: null,
        canSeeFolder: true,
      }),
      false,
    );
  });

  it("keeps copy for a visible live task and for alerts without a task", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: "task-1",
        task: { deletedAt: null, folderId: "open" },
        canSeeFolder: true,
      }),
      true,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: false,
      }),
      false,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: false,
        taskAlert: true,
      }),
      false,
    );
  });

  it("renders generic copy for legacy meta with taskId null", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: null,
        task: null,
        canSeeFolder: true,
      }),
      false,
    );
  });

  it("redacts a task alert whose meta taskId is undefined", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: true,
        taskAlert: true,
      }),
      false,
    );
  });

  it("checks task copy for task types even when taskAlert is omitted", () => {
    assert.equal(
      notificationNeedsTaskCopyCheck({ type: "TASK_ASSIGNED" }),
      true,
    );
    assert.equal(
      notificationNeedsTaskCopyCheck({
        type: "TASK_UPDATED",
        taskId: undefined,
      }),
      true,
    );
    assert.equal(
      notificationNeedsTaskCopyCheck({ type: "DEADLINE_SOON", taskId: null }),
      true,
    );
    assert.equal(
      notificationNeedsTaskCopyCheck({ type: "FRIEND_REQUEST" }),
      false,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: true,
      }),
      false,
    );
  });
});
