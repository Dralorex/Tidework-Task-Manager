import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  previewPrivateDataUserId,
  previewTargetIsCurrentMember,
  previewVisiblePrivateTags,
} from "./folder-preview";

describe("workspace preview privacy", () => {
  it("keeps private tag ownership on the admin while previewing a member", () => {
    const adminId = "admin-1";
    const memberId = "member-1";
    const privateTagOwner = previewPrivateDataUserId(adminId);
    assert.equal(privateTagOwner, adminId);
    assert.notEqual(privateTagOwner, memberId);
  });

  it("shows no private tags that belong to the previewed member", () => {
    const visible = previewVisiblePrivateTags({
      adminUserId: "admin-1",
      previewMemberId: "member-1",
      tags: [
        { name: "admin-secret", creatorId: "admin-1" },
        { name: "member-secret", creatorId: "member-1" },
      ],
    });
    assert.deepEqual(
      visible.map((tag) => tag.name),
      ["admin-secret"],
    );
    assert.equal(
      visible.some((tag) => tag.creatorId === "member-1"),
      false,
    );
  });

  it("rejects a deleted or missing preview target", () => {
    assert.equal(
      previewTargetIsCurrentMember({ membershipFound: true, deletedAt: null }),
      true,
    );
    assert.equal(
      previewTargetIsCurrentMember({
        membershipFound: true,
        deletedAt: new Date(),
      }),
      false,
    );
    assert.equal(
      previewTargetIsCurrentMember({ membershipFound: false, deletedAt: null }),
      false,
    );
  });
});
