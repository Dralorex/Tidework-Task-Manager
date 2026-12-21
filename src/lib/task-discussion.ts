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
