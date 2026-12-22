/** Unread when someone else posted after this viewer last opened the discussion. */
export function taskDiscussionUnread(opts: {
  viewerId: string;
  lastReadAt: Date | null;
  comments: { authorId: string; createdAt: Date; deletedAt: Date | null }[];
}) {
  return opts.comments.some((comment) => {
    if (comment.deletedAt || comment.authorId === opts.viewerId) return false;
    if (!opts.lastReadAt) return true;
    return comment.createdAt > opts.lastReadAt;
  });
}

export function normalizeTaskComment(raw: string) {
  return raw.replace(/\r\n/g, "\n").trim();
}

export const TASK_COMMENT_PAGE_SIZE = 100;
export const WORKSPACE_TASK_TAKE = 500;
export const WORKSPACE_DISCUSSION_TAKE = 2000;

/** Newest-first page; the extra row means older comments are still reachable. */
export function pageTaskCommentsNewestFirst<T>(
  commentsNewestFirst: T[],
  pageSize = TASK_COMMENT_PAGE_SIZE,
) {
  return {
    page: commentsNewestFirst.slice(0, pageSize),
    hasMore: commentsNewestFirst.length > pageSize,
  };
}

export function commentIsOlderThanCursor(
  comment: { createdAt: Date | string; id: string },
  cursor: { createdAt: Date | string; id: string },
) {
  const commentAt = new Date(comment.createdAt).getTime();
  const cursorAt = new Date(cursor.createdAt).getTime();
  if (commentAt < cursorAt) return true;
  return commentAt === cursorAt && comment.id < cursor.id;
}

/** Load-older page: comments strictly older than the cursor, newest first. */
export function loadOlderCommentPage<T extends { createdAt: Date | string; id: string }>(
  commentsNewestFirst: T[],
  cursor: { createdAt: Date | string; id: string },
  pageSize = TASK_COMMENT_PAGE_SIZE,
) {
  const older = commentsNewestFirst.filter((comment) =>
    commentIsOlderThanCursor(comment, cursor),
  );
  return pageTaskCommentsNewestFirst(older, pageSize);
}

export function showingFirstNotice(
  shown: number,
  truncated: boolean,
  noun: string,
) {
  if (!truncated) return null;
  return `Showing first ${shown} ${noun}.`;
}
