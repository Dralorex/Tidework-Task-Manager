import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  absorbServerMembers,
  dirtyAgainst,
  sameMemberConflict,
  selectedFromMembers,
} from "./approval-dirty";

describe("approval dirty absorb", () => {
  it("keeps A's dirty toggle when B's server flag arrives mid-save", () => {
    const members = [
      { userId: "a", membershipId: "ma", mustSendApproval: false },
      { userId: "b", membershipId: "mb", mustSendApproval: true },
    ];
    const current = new Set(["a"]);
    const previousBaseline = new Set<string>();
    const absorbed = absorbServerMembers({
      current,
      previousBaseline,
      members,
    });
    assert.equal(absorbed.nextSelected.has("a"), true);
    assert.equal(absorbed.nextSelected.has("b"), true);
    const dirty = dirtyAgainst(
      absorbed.nextSelected,
      absorbed.nextServer,
      members.map((member) => member.userId),
    );
    assert.deepEqual([...dirty], ["a"]);
  });

  it("drops a rejoined member so the rejoin default is not overwritten", () => {
    const before = [
      { userId: "b", membershipId: "old", mustSendApproval: false },
    ];
    const current = selectedFromMembers(before);
    current.add("b");
    const afterRejoin = [
      { userId: "b", membershipId: "new", mustSendApproval: false },
    ];
    const absorbed = absorbServerMembers({
      current,
      previousBaseline: selectedFromMembers(before),
      members: afterRejoin,
      previousMembers: before,
    });
    assert.equal(absorbed.nextSelected.has("b"), false);
  });

  it("toggle back leaves an empty dirty set", () => {
    const baseline = new Set<string>();
    const current = new Set<string>();
    assert.equal(dirtyAgainst(current, baseline, ["a"]).size, 0);
  });

  it("same-member concurrent change is surfaced instead of silent local-wins", () => {
    const first = [
      { userId: "a", membershipId: "ma", mustSendApproval: true },
    ];
    const second = [
      { userId: "a", membershipId: "ma", mustSendApproval: false },
    ];
    const conflict = sameMemberConflict({
      current: new Set<string>(),
      previousBaseline: selectedFromMembers(first),
      members: second,
    });
    assert.equal(conflict, "a");
  });

  it("same-member concurrent last write is the saved flag", () => {
    const first = [
      { userId: "a", membershipId: "ma", mustSendApproval: true },
    ];
    const second = [
      { userId: "a", membershipId: "ma", mustSendApproval: false },
    ];
    const absorbed = absorbServerMembers({
      current: selectedFromMembers(first),
      previousBaseline: selectedFromMembers(first),
      members: second,
      previousMembers: first,
    });
    assert.equal(absorbed.nextSelected.has("a"), false);
    assert.equal(
      dirtyAgainst(absorbed.nextSelected, absorbed.nextServer, ["a"]).size,
      0,
    );
  });
});
