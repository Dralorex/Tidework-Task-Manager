export const DIGEST_TASK_SCAN = 400;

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
