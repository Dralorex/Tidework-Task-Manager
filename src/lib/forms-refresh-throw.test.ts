import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formActionError,
  formActionFailed,
  inlineFormResult,
  inlineFormSignals,
} from "./form-action-result";
import { matrixGrantFor } from "./folder-permissions";
import { notificationShowsTaskCopy } from "./notification-task-copy";
import { sameMemberConflict, selectedFromMembers } from "./approval-dirty";

describe("commit-then-refresh forms", () => {
  it("treats a null action result as failure, not success", () => {
    assert.equal(formActionFailed(null), true);
    assert.equal(formActionFailed(undefined), true);
    assert.equal(formActionFailed({ ok: false, error: "Nope." }), true);
    assert.equal(formActionFailed({ ok: true }), false);
    assert.equal(formActionError(null, "Try again."), "Try again.");
    assert.equal(formActionError({ ok: false, error: "Nope." }, "Try again."), "Nope.");
    assert.equal(formActionError({ ok: true }, "Try again."), null);
    assert.deepEqual(inlineFormResult(null), {
      ok: false,
      error: "Something went wrong. Try again.",
    });
    assert.equal(inlineFormResult({ ok: true }).ok, true);
    const failed = inlineFormSignals({ result: null });
    assert.equal(failed.ok, false);
    assert.equal(failed.saved, false);
    assert.equal(failed.toast, null);
    const toasted = inlineFormSignals({
      result: { ok: true },
      successMessage: "Saved.",
    });
    assert.equal(toasted.toast, "Saved.");
    assert.equal(toasted.saved, false);
    const refreshThrow = inlineFormSignals({
      result: { ok: true },
      refreshThrew: true,
    });
    assert.equal(refreshThrow.ok, true);
    assert.equal(refreshThrow.locked, true);
    assert.equal(refreshThrow.saved, false);
  });

  it("keeps a child review grant visible under an always-accessible parent", () => {
    const folders = [
      {
        id: "parent",
        parentId: null,
        restricted: false,
        alwaysAccessible: true,
      },
      {
        id: "child",
        parentId: "parent",
        restricted: true,
        alwaysAccessible: false,
      },
    ];
    const grants = [
      {
        folderId: "child",
        roleId: "role-a",
        canView: true,
        canClaim: true,
        canReview: true,
        canAdmin: false,
      },
    ];
    const grant = matrixGrantFor(folders[1]!, "role-a", grants, folders);
    assert.equal(grant.canReview, true);
    assert.equal(grant.canClaim, true);
  });

  it("redacts legacy notifications whose taskId is missing", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: true,
      }),
      false,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: null,
        task: null,
        canSeeFolder: true,
        taskAlert: false,
      }),
      false,
    );
  });

  it("surfaces a same-member approval conflict", () => {
    const first = [{ userId: "a", membershipId: "ma", mustSendApproval: true }];
    const second = [{ userId: "a", membershipId: "ma", mustSendApproval: false }];
    assert.equal(
      sameMemberConflict({
        current: new Set<string>(),
        previousBaseline: selectedFromMembers(first),
        members: second,
      }),
      "a",
    );
  });
});
