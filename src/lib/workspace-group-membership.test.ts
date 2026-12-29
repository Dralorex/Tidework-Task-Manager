import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  groupChatCreateBlocked,
  groupChatLimitMessage,
  workspaceGroupMemberDelta,
} from "./workspace-group-membership";

describe("workspace group membership", () => {
  it("adds later joiners and drops people who left the workspace", () => {
    const delta = workspaceGroupMemberDelta(
      ["owner", "later-joiner"],
      ["owner", "removed-member"],
    );
    assert.deepEqual(delta.toAdd, ["later-joiner"]);
    assert.deepEqual(delta.toRemove, ["removed-member"]);
  });

  it("disables Create on Free once the workspace already has its one group", () => {
    assert.equal(groupChatCreateBlocked(1, 1), true);
    assert.equal(groupChatCreateBlocked(0, 1), false);
    assert.equal(groupChatCreateBlocked(4, null), false);
    assert.match(
      groupChatLimitMessage(1) ?? "",
      /Free workspaces include 1 group chat/,
    );
  });
});
