import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  capDigestBucket,
  DIGEST_TEAMMATE_SCOPE,
  digestBucketsFilled,
  filterDigestTasksBeforeTake,
} from "./digest-bounds";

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

  it("keeps paging until buckets fill and surfaces Showing first N", () => {
    assert.equal(
      digestBucketsFilled({
        overdue: Array.from({ length: 40 }),
        dueSoon: Array.from({ length: 40 }),
        inReview: Array.from({ length: 39 }),
        claimedOpen: Array.from({ length: 40 }),
      }),
      false,
    );
    const capped = capDigestBucket(Array.from({ length: 41 }, (_, i) => i));
    assert.equal(capped.items.length, 40);
    assert.equal(capped.notice, "Showing first 40.");
    assert.match(DIGEST_TEAMMATE_SCOPE, /teammates/);
  });
});
