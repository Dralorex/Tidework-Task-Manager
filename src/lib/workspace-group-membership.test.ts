import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  groupChatCreateBlocked,
  groupChatLimitMessage,
  workspaceGroupMemberDelta,
} from "./workspace-group-membership";

function read(path: string) {
  return readFileSync(path, "utf8");
}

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

  it("syncs workspace groups on join, leave, removal, and chat open", () => {
    const chat = read("src/app/app/chat/page.tsx");
    assert.match(chat, /syncWorkspaceGroupsForUser/);
    const floating = read("src/app/actions/floating-chat.ts");
    assert.match(floating, /syncWorkspaceGroupsForUser/);

    const workspaces = read("src/app/actions/workspaces.ts");
    assert.match(workspaces, /acceptInviteAction/);
    assert.match(workspaces, /syncWorkspaceGroupMembers/);
    assert.match(workspaces, /leaveWorkspaceAction/);
    assert.match(workspaces, /kickMemberAction/);

    const create = read("src/app/actions/social.ts");
    assert.match(create, /workspaceMembers/);
    assert.match(create, /syncWorkspaceGroupMembers/);

    const form = read("src/app/components/create-workspace-group-form.tsx");
    assert.match(form, /disabled/);
    assert.match(form, /groupChatCreateBlocked/);
    assert.match(form, /limitMessage/);
    assert.doesNotMatch(form, /FriendInvitePicker/);
  });
});
