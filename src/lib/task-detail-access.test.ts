import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hiddenFolderTaskDetail,
  taskDetailAllowed,
} from "./task-detail-access";

describe("task detail folder access", () => {
  it("gives a member without folder view no checklist, history, or comments", () => {
    const memberCanViewHiddenFolder = false;
    assert.equal(taskDetailAllowed(memberCanViewHiddenFolder), false);
    const detail = hiddenFolderTaskDetail();
    assert.equal(detail.ok, false);
    assert.equal("checklistItems" in detail, false);
    assert.equal("activities" in detail, false);
    assert.equal("comments" in detail, false);
  });

  it("loads detail only after folder view succeeds", () => {
    assert.equal(taskDetailAllowed(true), true);
  });
});
