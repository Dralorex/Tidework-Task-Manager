export const DIGEST_TASK_SCAN = 400;
export const DIGEST_BUCKET_CAP = 40;
export const DIGEST_PAGE_SIZE = 200;
export const DIGEST_MAX_PAGES = 10;

/**
 * Overdue and due-soon include teammates’ visible unfinished tasks.
 * Claimed is the viewer’s own open/claimed work. Needs review is the
 * review queue plus the viewer’s own in-review tasks.
 */
export const DIGEST_TEAMMATE_SCOPE =
  "Overdue and due soon include teammates’ visible tasks. Claimed is your own work.";

/** Filter hidden folders out before applying the digest take. */
export function filterDigestTasksBeforeTake<T extends { folderId: string }>(
  tasks: T[],
  accessibleFolderIds: ReadonlySet<string>,
  take = DIGEST_TASK_SCAN,
): T[] {
  return tasks
    .filter((task) => accessibleFolderIds.has(task.folderId))
    .slice(0, take);
}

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
