import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { canCompleteOwnTask, defaultMustSendApproval } from "./task-complete";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("workspace approval rules", () => {
  it("lets only the owner save who still sends work for approval", () => {
    const actions = read("src/app/actions/workspaces.ts");
    const fn = actions.slice(actions.indexOf("export async function updateApprovalRequiredAction"));
    assert.match(fn, /isOwnerOnlyAction\(membership\.role\)/);
    assert.match(fn, /mustSendApproval/);
    assert.match(fn, /requiredIds\.has\(member\.userId\)/);
  });

  it("defaults editor and member to sending work for review", () => {
    assert.equal(defaultMustSendApproval("EDITOR"), true);
    assert.equal(defaultMustSendApproval("MEMBER"), true);
    assert.equal(
      canCompleteOwnTask({
        role: "EDITOR",
        mustSendApproval: true,
        memberCount: 3,
        canReviewFolder: false,
        assigneeId: "ed",
        userId: "ed",
        status: "CLAIMED",
      }),
      false,
    );
  });
});
