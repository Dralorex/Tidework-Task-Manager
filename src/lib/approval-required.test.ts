import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("workspace approval rules", () => {
  it("lets only the owner save who still sends work for approval", () => {
    const actions = read("src/app/actions/workspaces.ts");
    const fn = actions.slice(actions.indexOf("export async function updateApprovalRequiredAction"));
    assert.match(fn, /isOwnerOnlyAction\(membership\.role\)/);
    assert.match(fn, /mustSendApproval/);
    assert.match(fn, /member\.role !== "MEMBER"/);
  });

  it("keeps one-click complete off when that person must send for approval", () => {
    const complete = read("src/app/actions/tasks.ts");
    const fn = complete.slice(complete.indexOf("export async function completeOwnTaskAction"));
    assert.match(fn, /membership\.mustSendApproval/);

    const row = read("src/app/components/workspace-task-row.tsx");
    assert.match(row, /!mustSendApproval/);
  });
});
