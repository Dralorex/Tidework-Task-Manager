import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { searchTaskRelevance } from "./task-search";

const task = {
  name: "Pay rent",
  description: "Send the December transfer",
  folder: { name: "Home" },
  tags: [{ tag: { name: "bills" } }],
  assignee: { username: "derek", nickname: "Derek" },
  createdBy: { username: "muse", nickname: null },
};

describe("task search", () => {
  it("matches description, tags, folders, and people", () => {
    assert.ok(searchTaskRelevance("december", task) > 0);
    assert.ok(searchTaskRelevance("bills", task) > 0);
    assert.ok(searchTaskRelevance("home", task) > 0);
    assert.ok(searchTaskRelevance("derek", task) > 0);
    assert.ok(searchTaskRelevance("muse", task) > 0);
  });

  it("ranks a name match above a description match", () => {
    assert.ok(searchTaskRelevance("rent", task) > searchTaskRelevance("december", task));
  });

  it("returns zero when nothing matches", () => {
    assert.equal(searchTaskRelevance("spaceship", task), 0);
  });

  it("matches checklist labels, completion notes, and discussion", () => {
    const noted = {
      ...task,
      completionComment: "Left the receipt in the drawer",
      checklistItems: [{ label: "Photograph the meter" }],
      comments: [{ body: "Ask the landlord about parking" }],
    };
    assert.ok(searchTaskRelevance("receipt", noted) > 0);
    assert.ok(searchTaskRelevance("meter", noted) > 0);
    assert.ok(searchTaskRelevance("parking", noted) > 0);
  });
});
