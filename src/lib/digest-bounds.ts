export const DIGEST_BUCKET_CAP = 40;
export const DIGEST_PAGE_SIZE = 200;
export const DIGEST_MAX_PAGES = 10;

export function digestBucketsFilled(
  buckets: { overdue: unknown[]; dueSoon: unknown[]; inReview: unknown[]; claimedOpen: unknown[] },
  cap = DIGEST_BUCKET_CAP,
) {
  return (
    buckets.overdue.length >= cap &&
    buckets.dueSoon.length >= cap &&
    buckets.inReview.length >= cap &&
    buckets.claimedOpen.length >= cap
  );
}

export function capDigestBucket<T>(items: T[], cap = DIGEST_BUCKET_CAP) {
  return {
    items: items.slice(0, cap),
    truncated: items.length > cap,
    notice: items.length > cap ? `Showing first ${cap}.` : null,
  };
}
