import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  capDigestBucket,
  digestBucketsFilled,
} from "./digest-bounds";

describe("digest bounds", () => {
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
  });
});
