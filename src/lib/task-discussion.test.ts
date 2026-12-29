import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  pageTaskCommentsNewestFirst,
  showingFirstNotice,
  taskDiscussionUnread,
} from "./task-discussion";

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

  it("keeps the 101st comment reachable on the next page", () => {
    const comments = Array.from({ length: 101 }, (_, index) => ({
      id: `c-${String(101 - index).padStart(3, "0")}`,
      createdAt: new Date(Date.UTC(2026, 11, 22, 12, 0, 101 - index)),
    }));
    const first = pageTaskCommentsNewestFirst(comments, 100);
    assert.equal(first.page.length, 100);
    assert.equal(first.hasMore, true);
    assert.equal(first.page[0]?.id, "c-101");
    const cursor = first.page[first.page.length - 1];
    assert.ok(cursor);
    const older = comments.filter(
      (comment) =>
        comment.createdAt < cursor.createdAt ||
        (comment.createdAt.getTime() === cursor.createdAt.getTime() &&
          comment.id < cursor.id),
    );
    const second = pageTaskCommentsNewestFirst(older, 100);
    assert.equal(second.page[0]?.id, "c-001");
    assert.equal(second.hasMore, false);
    assert.equal(showingFirstNotice(2000, true, "comments"), "Showing first 2000 comments.");
    assert.equal(showingFirstNotice(500, false, "tasks"), null);
  });

  it("loads the 101st comment through the same cursor page as the load-older action", async (t) => {
    const { canSeedTestDatabase, prismaTestDatabaseUrl } = await import(
      "../../e2e/fixtures/guard"
    );
    const url = prismaTestDatabaseUrl();
    if (!url || !canSeedTestDatabase()) {
      t.skip("Needs a local or test-named database.");
      return;
    }

    const { PrismaClient } = await import("../generated/prisma/client");
    const { createPrismaAdapter } = await import("./prisma-adapter");
    const prisma = new PrismaClient({ adapter: createPrismaAdapter(url) });
    const stamp = `sec_comments_${Date.now()}`;
    let ownerId: string | undefined;
    let workspaceId: string | undefined;

    try {
      const owner = await prisma.user.create({
        data: { username: stamp, passwordHash: "x" },
      });
      ownerId = owner.id;
      const workspace = await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: owner.id,
          memberships: { create: { userId: owner.id, role: "OWNER" } },
        },
      });
      workspaceId = workspace.id;
      const folder = await prisma.folder.create({
        data: { workspaceId: workspace.id, name: "Talk" },
      });
      const task = await prisma.task.create({
        data: {
          workspaceId: workspace.id,
          folderId: folder.id,
          name: "Paged comments",
          createdById: owner.id,
        },
      });
      const start = Date.UTC(2026, 11, 22, 12, 0, 0);
      await prisma.taskComment.createMany({
        data: Array.from({ length: 101 }, (_, index) => ({
          taskId: task.id,
          authorId: owner.id,
          body: `comment-${index + 1}`,
          createdAt: new Date(start + index * 1000),
        })),
      });

      const firstRows = await prisma.taskComment.findMany({
        where: { taskId: task.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 101,
      });
      const first = pageTaskCommentsNewestFirst(firstRows, 100);
      assert.equal(first.page.length, 100);
      assert.equal(first.hasMore, true);
      const cursor = first.page[first.page.length - 1];
      assert.ok(cursor);
      const olderRows = await prisma.taskComment.findMany({
        where: {
          taskId: task.id,
          OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 101,
      });
      const second = pageTaskCommentsNewestFirst(olderRows, 100);
      assert.equal(second.page.length, 1);
      assert.equal(second.page[0]?.body, "comment-1");
      assert.equal(second.hasMore, false);
    } finally {
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      if (ownerId) {
        await prisma.user.deleteMany({ where: { id: ownerId } });
      }
      await prisma.$disconnect();
    }
  });
});
