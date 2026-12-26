import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canCompleteOwnTask, defaultMustSendApproval } from "./task-complete";

const claimed = {
  assigneeId: "u1",
  userId: "u1",
  status: "CLAIMED" as const,
  canReviewFolder: true,
};

describe("one-step complete defaults", () => {
  it("requires approval by default for editor and below", () => {
    assert.equal(defaultMustSendApproval("OWNER"), false);
    assert.equal(defaultMustSendApproval("ADMIN"), false);
    assert.equal(defaultMustSendApproval("EDITOR"), true);
    assert.equal(defaultMustSendApproval("MEMBER"), true);
  });

  it("lets an admin complete their own claimed task", () => {
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        role: "ADMIN",
        mustSendApproval: false,
        memberCount: 4,
      }),
      true,
    );
  });

  it("blocks an editor who is not the solo reviewer from self-approving by default", () => {
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        role: "EDITOR",
        mustSendApproval: true,
        memberCount: 4,
      }),
      false,
    );
  });

  it("lets a solo claimer who can review auto-approve", () => {
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        role: "MEMBER",
        mustSendApproval: true,
        memberCount: 1,
        canReviewFolder: true,
      }),
      true,
    );
  });

  it("lets an owner override enable an editor", () => {
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        role: "EDITOR",
        mustSendApproval: false,
        memberCount: 4,
      }),
      true,
    );
  });

  it("blocks a non-admin from one-step completing an OPEN assigned task", () => {
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        status: "OPEN",
        role: "EDITOR",
        mustSendApproval: false,
        memberCount: 4,
      }),
      false,
    );
    assert.equal(
      canCompleteOwnTask({
        ...claimed,
        status: "OPEN",
        role: "ADMIN",
        mustSendApproval: false,
        memberCount: 4,
      }),
      true,
    );
  });
});
