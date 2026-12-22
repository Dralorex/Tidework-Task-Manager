import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterDigestTasksBeforeTake } from "./digest-bounds";

describe("digest bounds", () => {
  it("still shows a visible task after more than 400 hidden tasks", () => {
    const hidden = Array.from({ length: 401 }, (_, index) => ({
      id: `hidden-${index}`,
      folderId: "secret",
    }));
    const visible = { id: "visible-1", folderId: "open" };
    const selected = filterDigestTasksBeforeTake(
      [...hidden, visible],
      new Set(["open"]),
      400,
    );
    assert.equal(selected.length, 1);
    assert.equal(selected[0]?.id, "visible-1");
  });
});
