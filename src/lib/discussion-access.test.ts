import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { canSeedTestDatabase, randomSessionToken } from "../../e2e/fixtures/guard";
import { installDom } from "./test-support/dom";

let sessionToken = "";

mock.module("server-only", { namedExports: {} });
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) =>
        name === "rowgon_session" && sessionToken ? { value: sessionToken } : undefined,
      set: () => {},
      delete: () => {},
    }),
    headers: async () => new Headers(),
  },
});
mock.module("next/cache", {
  namedExports: { revalidatePath: () => {}, revalidateTag: () => {} },
});

const dom = installDom();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `sec_discuss_${Date.now()}`;

describe("task discussion behavior", { skip: skipDb }, async () => {
  const { prisma } = await import("./db");
  const userIds: string[] = [];
  let workspaceId = "";
  let openTaskId = "";
  let hiddenTaskId = "";
  let hiddenCommentId = "";
  let memberToken = "";
  let ownerId = "";
  let ownerToken = "";

  async function makeUser(name: string) {
    const user = await prisma.user.create({
      data: { username: `${stamp}_${name}`, passwordHash: "x" },
    });
    userIds.push(user.id);
    const token = randomSessionToken();
    await prisma.session.create({
      data: { token, userId: user.id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
    });
    return { id: user.id, token };
  }

  before(async () => {
    const owner = await makeUser("owner");
    const member = await makeUser("member");
    ownerId = owner.id;
    ownerToken = owner.token;
    memberToken = member.token;
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId,
        memberships: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER" },
          ],
        },
      },
    });
    workspaceId = workspace.id;
    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: "Insiders" },
    });
    const open = await prisma.folder.create({ data: { workspaceId, name: "Open" } });
    const hidden = await prisma.folder.create({
      data: {
        workspaceId,
        name: "Hidden",
        hideFromUnauthorized: true,
        requiredRoles: {
          create: { roleId: role.id, canView: true, canClaim: true },
        },
      },
    });
    const task = (folderId: string, name: string) =>
      prisma.task.create({ data: { workspaceId, folderId, name, createdById: ownerId } });
    openTaskId = (await task(open.id, "Open talk")).id;
    hiddenTaskId = (await task(hidden.id, "Secret talk")).id;
    hiddenCommentId = (
      await prisma.taskComment.create({
        data: { taskId: hiddenTaskId, authorId: ownerId, body: "private-comment" },
      })
    ).id;
  });

  after(async () => {
    sessionToken = "";
    if (workspaceId) await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const commentForm = (fields: Record<string, string>) => {
    const form = new globalThis.FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return form;
  };

  it("refuses comment reads and posts without folder view access", async () => {
    const detail = await import("../app/actions/task-detail");
    const comments = await import("../app/actions/task-comments");
    sessionToken = memberToken;

    const read = await detail.loadTaskDetailAction(hiddenTaskId);
    const older = await detail.loadOlderTaskCommentsAction(hiddenTaskId, {
      createdAt: new Date(Date.now() + 1000).toISOString(),
      id: "z",
    });
    for (const result of [read, older]) {
      assert.equal(result.ok, false);
      assert.equal(JSON.stringify(result).includes("private-comment"), false);
    }
    const posted = await comments.postTaskCommentAction(
      null,
      commentForm({ taskId: hiddenTaskId, body: "let me in" }),
    );
    assert.deepEqual(posted, { ok: false, error: "Task not found." });
    const edited = await comments.editTaskCommentAction(
      null,
      commentForm({ commentId: hiddenCommentId, body: "changed" }),
    );
    assert.equal(edited.ok, false);
    assert.equal((await comments.deleteTaskCommentAction(null, commentForm({ commentId: hiddenCommentId }))).ok, false);
    const stored = await prisma.taskComment.findMany({ where: { taskId: hiddenTaskId } });
    assert.deepEqual(stored.map((c) => [c.body, c.deletedAt]), [["private-comment", null]]);
  });

  it("loads comment 101 through the real load-older action", async () => {
    const detail = await import("../app/actions/task-detail");
    const start = Date.UTC(2026, 11, 22, 12, 0, 0);
    await prisma.taskComment.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        taskId: openTaskId,
        authorId: ownerId,
        body: `comment-${index + 1}`,
        createdAt: new Date(start + index * 1000),
      })),
    });
    sessionToken = ownerToken;
    const first = await detail.loadTaskDetailAction(openTaskId);
    assert.ok(first.ok && first.olderCursor);
    assert.equal(first.comments.length, 100);
    assert.equal(first.hasMoreComments, true);
    const second = await detail.loadOlderTaskCommentsAction(openTaskId, first.olderCursor);
    assert.ok(second.ok);
    assert.deepEqual(second.comments.map((c) => c.body), ["comment-1"]);
    assert.equal(second.hasMoreComments, false);
  });

  it("counts live comment bytes toward task storage", async () => {
    const { getStorageSnapshot } = await import("./storage-usage");
    const before = (await getStorageSnapshot(workspaceId)).taskBytes;
    const comment = await prisma.taskComment.create({
      data: { taskId: openTaskId, authorId: ownerId, body: "é".repeat(500) },
    });
    assert.equal((await getStorageSnapshot(workspaceId)).taskBytes, before + 1000);
    await prisma.taskComment.update({
      where: { id: comment.id },
      data: { deletedAt: new Date() },
    });
    assert.equal((await getStorageSnapshot(workspaceId)).taskBytes, before);
  });

  it("keeps old task comments when chat retention and the purge job run", async () => {
    const { purgeExpiredChatMessages } = await import("./chat-retention");
    const { runRetentionPurgeStub } = await import("./cron-handlers");
    const old = new Date("2020-01-01T00:00:00Z");
    await prisma.workspace.update({ where: { id: workspaceId }, data: { chatRetention: "30d" } });
    const group = await prisma.chatGroup.create({
      data: { workspaceId, name: "Old chat", createdById: ownerId },
    });
    const comment = await prisma.taskComment.create({
      data: { taskId: openTaskId, authorId: ownerId, body: "ancient", createdAt: old },
    });
    for (const purge of [purgeExpiredChatMessages, runRetentionPurgeStub]) {
      const message = await prisma.message.create({
        data: { groupId: group.id, senderId: ownerId, body: "ancient chat", createdAt: old },
      });
      await purge();
      // The expired message proves this run really purged something.
      assert.equal(await prisma.message.findUnique({ where: { id: message.id } }), null);
      assert.ok(await prisma.taskComment.findUnique({ where: { id: comment.id } }));
    }
  });

  it("offers no way to attach, paste, or drop a file into a comment", async () => {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { TaskDiscussion } = await import("../app/components/task-discussion");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          createElement(TaskDiscussion, {
            taskId: openTaskId,
            userId: ownerId,
            canModerate: false,
            comments: [],
            onChanged: () => assert.fail("nothing should be saved"),
          }),
        ),
      );
      assert.equal(host.querySelector('input[type="file"]'), null);
      // No rendered element carries a paste or drop handler, whatever the payload would be.
      for (const element of host.querySelectorAll("*")) {
        const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
        const props = key ? (element as unknown as Record<string, object>)[key]! : {};
        assert.deepEqual(
          Object.keys(props).filter((name) => /^on(Paste|Drop|DragOver)/.test(name)),
          [],
        );
      }
      const textarea = host.querySelector("textarea");
      assert.ok(textarea);
      for (const type of ["paste", "drop"]) {
        const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
        await act(async () => void textarea.dispatchEvent(event));
        assert.equal(event.defaultPrevented, false, `${type} is handled by custom code`);
      }
      assert.equal(textarea.value, "");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
