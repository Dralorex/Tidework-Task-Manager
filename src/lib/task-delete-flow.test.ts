import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { makeUser, mockNext, mount, pageText, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `taskdel_${Date.now()}`;

describe("task delete flow", { skip: skipDb }, async () => {
  const { createElement } = await import("react");
  const { prisma } = await import("./db");
  let owner: Awaited<ReturnType<typeof makeUser>>;
  let workspaceId = "";
  let folderId = "";
  let membershipId = "";

  const makeTask = (name: string, deletedAt: Date | null = null) =>
    prisma.task.create({
      data: {
        workspaceId,
        folderId,
        name,
        createdById: owner.id,
        assigneeId: owner.id,
        status: "CLAIMED",
        dueDate: new Date("2026-12-30T12:00:00Z"),
        deletedAt,
      },
    });

  before(async () => {
    owner = await makeUser(stamp);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: { create: { userId: owner.id, role: "OWNER" } },
      },
      include: { memberships: true },
    });
    workspaceId = workspace.id;
    membershipId = workspace.memberships[0]!.id;
    folderId = (await prisma.folder.create({ data: { workspaceId, name: "Work" } })).id;
    session.token = owner.token;
  });

  after(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: owner.id } });
    await prisma.$disconnect();
  });

  it("asks in the task menu and deletes only after that second click", async () => {
    const { WorkspaceTaskRow } = await import("../app/components/workspace-task-row");
    const task = await makeTask("Ask me first");
    const view = await mount(
      createElement(WorkspaceTaskRow, {
        workspaceId,
        userId: owner.id,
        canEdit: true,
        isRoot: false,
        completeRole: "OWNER",
        task: {
          ...task,
          assignee: null,
          lastUnclaimedBy: null,
          lastSentBackBy: null,
          folder: { id: folderId, name: "Work" },
          tags: [],
          checklistItems: [],
          activities: [],
          detailsLoaded: true,
          canAdminFolder: true,
          canEditTask: true,
        },
      }),
    );
    let nativeConfirms = 0;
    window.confirm = () => ((nativeConfirms += 1), true);
    const deletedAt = async () =>
      (await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).deletedAt;
    try {
      await view.click("Task options");
      await view.click("Delete");
      assert.match(view.text(), /Delete task “Ask me first”\?/);
      assert.equal(await deletedAt(), null);
      await view.click("Delete");
      await view.until(deletedAt);
      assert.equal(nativeConfirms, 0);
    } finally {
      await view.unmount();
    }
  });

  it("lets a folder admin, or the person who deleted, undo", async () => {
    const { canUndoDeleteTask } = await import("./task-undo");
    assert.equal(canUndoDeleteTask({ canFolderAdmin: true }), true);
    assert.equal(canUndoDeleteTask({ canFolderAdmin: false }), false);
    assert.equal(
      canUndoDeleteTask({ canFolderAdmin: false, deletedById: "me", userId: "me" }),
      true,
    );
  });

  it("hides soft-deleted tasks from workspace, calendar, and chat views", async () => {
    const live = await makeTask("Still visible task");
    const gone = await makeTask("Soft deleted task", new Date());

    const { default: WorkspacePage } = await import("../app/app/w/[workspaceId]/page");
    for (const searchParams of [{ folder: folderId }, { folder: folderId, task: gone.id }]) {
      const text = pageText(
        await WorkspacePage({
          params: Promise.resolve({ workspaceId }),
          searchParams: Promise.resolve(searchParams),
        }),
      );
      assert.match(text, /Still visible task/);
      assert.doesNotMatch(text, /Soft deleted task/);
    }

    const { loadCalendarTasks } = await import("./calendar-tasks");
    const names = (
      await loadCalendarTasks({
        userId: owner.id,
        workspaceIds: [workspaceId],
        scope: "workspace",
        memberships: [
          {
            id: membershipId,
            workspaceId,
            role: "OWNER",
            workspace: await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }),
          },
        ],
      })
    ).map((task) => task.name);
    assert.ok(names.includes("Still visible task"));
    assert.equal(names.includes("Soft deleted task"), false);

    const group = await prisma.chatGroup.create({
      data: {
        workspaceId,
        name: "Links",
        createdById: owner.id,
        members: { create: { userId: owner.id } },
      },
    });
    await prisma.message.create({
      data: {
        groupId: group.id,
        senderId: owner.id,
        body: `#task:${live.id} #task:${gone.id}`,
      },
    });
    const { default: ChatPage } = await import("../app/app/chat/page");
    const chat = pageText(await ChatPage({ searchParams: Promise.resolve({ group: group.id }) }));
    assert.match(chat, /Still visible task/);
    assert.doesNotMatch(chat, /Soft deleted task/);
  });
});
