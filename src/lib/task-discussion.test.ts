import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  pageTaskCommentsNewestFirst,
  showingFirstNotice,
  taskDiscussionUnread,
} from "./task-discussion";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("task discussion", () => {
  it("marks a task unread when someone else comments after the last read", () => {
    const comments = [
      {
        authorId: "other",
        createdAt: new Date("2026-12-21T08:00:00Z"),
        deletedAt: null,
      },
    ];
    assert.equal(
      taskDiscussionUnread({ viewerId: "me", lastReadAt: null, comments }),
      true,
    );
    assert.equal(
      taskDiscussionUnread({
        viewerId: "me",
        lastReadAt: new Date("2026-12-21T09:00:00Z"),
        comments,
      }),
      false,
    );
  });

  it("refuses comment reads and posts without folder view access", () => {
    const actions = read("src/app/actions/task-comments.ts");
    assert.match(actions, /assertCanAccessFolder/);
    assert.match(actions, /requireCommentTask/);

    const detail = read("src/app/actions/task-detail.ts");
    assert.match(detail, /assertCanAccessFolder/);
    assert.match(detail, /taskDetailAllowed/);
    assert.match(detail, /hiddenFolderTaskDetail/);
  });

  it("keeps chat retention from deleting task comments", () => {
    const retention = read("src/lib/chat-retention.ts");
    assert.match(retention, /prisma\.message\.deleteMany/);
    assert.doesNotMatch(retention, /taskComment/);
    assert.doesNotMatch(retention, /TaskComment/);

    const purge = read("src/lib/cron-handlers.ts");
    assert.doesNotMatch(purge, /taskComment/);
  });

  it("keeps the 101st comment reachable on the next page", () => {
    const comments = Array.from({ length: 101 }, (_, index) => ({
      id: `c-${101 - index}`,
    }));
    const first = pageTaskCommentsNewestFirst(comments, 100);
    assert.equal(first.page.length, 100);
    assert.equal(first.hasMore, true);
    assert.equal(first.page[0]?.id, "c-101");
    const second = pageTaskCommentsNewestFirst(comments.slice(100), 100);
    assert.equal(second.page[0]?.id, "c-1");
    assert.equal(second.hasMore, false);
    assert.equal(showingFirstNotice(2000, true, "comments"), "Showing first 2000 comments.");
    assert.equal(showingFirstNotice(500, false, "tasks"), null);
  });

  it("counts comment text toward task storage and keeps discussion text only", () => {
    const storage = read("src/lib/storage-usage.ts");
    assert.match(storage, /FROM "TaskComment"/);
    assert.match(storage, /FROM "Message"/);

    const ui = read("src/app/components/task-discussion.tsx");
    assert.doesNotMatch(ui, /type="file"/);
    assert.doesNotMatch(ui, /onPaste/);
    assert.doesNotMatch(ui, /onDrop/);
  });
});
