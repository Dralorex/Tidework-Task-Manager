/**
 * Under an alwaysAccessible folder, a creator with no grant may look and
 * nothing else, even on a task they claimed. A real grant still wins.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `floor_${Date.now()}`;

describe("alwaysAccessible is a view floor for the creator too", { skip: skipDb }, async () => {
  const { prisma } = await import("./db");
  const tasks = await import("../app/actions/tasks");
  const comments = await import("../app/actions/task-comments");
  const calendar = await import("../app/actions/calendar");
  const remainder = await import("../app/actions/plan-remainder");

  type Person = Awaited<ReturnType<typeof makeUser>>;
  let owner: Person;
  let holder: Person;
  let outsider: Person;
  let workspaceId = "";
  let roleId = "";
  let openFolderId = "";
  let viewerRoleId = "";
  let count = 0;

  before(async () => {
    owner = await makeUser(stamp);
    holder = await makeUser(`${stamp}_holder`);
    outsider = await makeUser(`${stamp}_outsider`);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: { create: { userId: owner.id, role: "OWNER" } },
      },
    });
    workspaceId = workspace.id;
    roleId = (await prisma.workspaceRole.create({ data: { workspaceId, name: "Insiders" } })).id;
    viewerRoleId = (await prisma.workspaceRole.create({ data: { workspaceId, name: "Viewers" } })).id;
    await prisma.membership.create({
      data: {
        workspaceId,
        userId: outsider.id,
        role: "EDITOR",
        customRoles: { create: { roleId: viewerRoleId } },
      },
    });
    await prisma.membership.create({
      data: { workspaceId, userId: holder.id, role: "EDITOR", customRoles: { create: { roleId } } },
    });
    openFolderId = (await prisma.folder.create({ data: { workspaceId, name: "Open" } })).id;
  });

  after(async () => {
    session.token = "";
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, holder.id, outsider.id] } } });
    await prisma.$disconnect();
  });

  const grants = () => ({
    create: { roleId, canView: true, canClaim: true, canReview: false, canAdmin: false },
  });

  type Target = { folderId: string; taskId: string; itemId: string; commentId: string; tagId: string };

  /** A task this person created, and by default holds, in a fresh folder. */
  async function scene(person: Person, nested: boolean, task: Record<string, unknown>) {
    count += 1;
    let folder = await prisma.folder.create({
      data: { workspaceId, name: `Floor ${count}`, alwaysAccessible: true, requiredRoles: grants() },
    });
    if (nested) {
      // An open subfolder would itself grant claim, so this one grants view only.
      folder = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: folder.id,
          name: `Child ${count}`,
          requiredRoles: {
            create: [
              ...[grants().create],
              { roleId: viewerRoleId, canView: true, canClaim: false, canReview: false, canAdmin: false },
            ],
          },
        },
      });
    }
    const tag = await prisma.tag.create({
      data: { workspaceId, name: `tag-${count}`, isPublic: false, creatorId: person.id },
    });
    const row = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `Task ${count}`,
        createdById: person.id,
        status: "CLAIMED",
        assigneeId: person.id,
        tags: { create: { tagId: tag.id } },
        checklistItems: { create: { label: "step" } },
        activities: { create: { type: "note", message: "earlier", actorId: person.id } },
        comments: { create: { authorId: person.id, body: "mine" } },
        ...task,
      },
      include: { checklistItems: true, comments: true },
    });
    return {
      folderId: folder.id,
      taskId: row.id,
      itemId: row.checklistItems[0]!.id,
      commentId: row.comments[0]!.id,
      tagId: tag.id,
    };
  }

  const snapshot = async (t: Target) =>
    JSON.stringify(
      await prisma.task.findMany({
        where: { id: t.taskId },
        include: {
          comments: true,
          checklistItems: true,
          activities: true,
          tags: { orderBy: { tagId: "asc" } },
        },
      }),
    );

  const onTask = (extra: Record<string, string> = {}) => (t: Target) =>
    form({ workspaceId, taskId: t.taskId, ...extra });
  const action =
    (fn: (prev: null, data: FormData) => Promise<unknown>, data: (t: Target) => FormData) =>
    (t: Target) =>
      fn(null, data(t));

  const unclaimed = { status: "OPEN", assigneeId: null };
  const done = { status: "DONE", completedAt: new Date(), completedFromStatus: "CLAIMED" };

  const cases: Array<{
    name: string;
    run: (t: Target) => Promise<unknown>;
    task?: Record<string, unknown>;
  }> = [
    { name: "claim", task: unclaimed, run: action(tasks.claimTaskAction, onTask()) },
    { name: "assign", task: unclaimed, run: (t) => tasks.assignTaskAction(null, form({ workspaceId, taskId: t.taskId, assignTo: owner.id })) },
    { name: "unclaim", run: action(tasks.unclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "force unclaim", run: action(tasks.forceUnclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "complete own", run: action(tasks.completeOwnTaskAction, onTask()) },
    { name: "complete", run: action(tasks.completeTaskAction, onTask({ comment: "done" })) },
    { name: "update", run: action(tasks.updateTaskAction, onTask({ name: "Renamed", priority: "HIGH" })) },
    { name: "move to folder", run: (t) => tasks.moveTaskToFolderAction(null, form({ workspaceId, taskId: t.taskId, folderId: openFolderId })) },
    { name: "delete", run: action(tasks.deleteTaskAction, onTask()) },
    { name: "undo delete", task: { deletedAt: new Date() }, run: action(tasks.undoDeleteTaskAction, onTask()) },
    { name: "undo complete", task: done, run: action(tasks.undoCompleteTaskAction, onTask()) },
    { name: "reopen completed", task: done, run: action(tasks.reopenCompletedTaskAction, onTask()) },
    { name: "review", task: { status: "IN_REVIEW" }, run: action(tasks.reviewTaskAction, onTask({ decision: "approve" })) },
    { name: "add checklist item", run: action(tasks.addChecklistItemAction, onTask({ label: "more" })) },
    { name: "toggle checklist item", run: (t) => tasks.toggleChecklistItemAction(null, form({ workspaceId, taskId: t.taskId, itemId: t.itemId })) },
    { name: "add private tag", run: action(tasks.addPrivateTagAction, onTask({ name: "extra" })) },
    { name: "add public tag", run: action(tasks.addPublicTagAction, onTask({ name: "public" })) },
    { name: "remove private tag", run: (t) => tasks.removeTaskTagAction(null, form({ workspaceId, taskId: t.taskId, tagId: t.tagId })) },
    { name: "post comment", run: action(comments.postTaskCommentAction, onTask({ body: "hi" })) },
    { name: "edit own comment", run: (t) => comments.editTaskCommentAction(null, form({ commentId: t.commentId, body: "changed" })) },
    { name: "delete own comment", run: (t) => comments.deleteTaskCommentAction(null, form({ commentId: t.commentId })) },
    { name: "calendar move", task: { dueDate: new Date("2027-01-04T12:00:00Z") }, run: (t) => calendar.moveCalendarItemAction("task", t.taskId, "2027-01-05") },
    { name: "delete completed", task: done, run: (t) => remainder.deleteCompletedTasksAction(null, form({ workspaceId, folderId: t.folderId })) },
    { name: "delete completed history", task: done, run: (t) => remainder.deleteCompletedHistoryAction(null, form({ workspaceId, folderId: t.folderId })) },
  ];

  async function outcome(run: () => Promise<unknown>) {
    try {
      return (await run()) as { ok?: boolean; error?: string };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  for (const [where, nested] of [["folder", false], ["ancestor", true]] as const) {
    it(`a creator with no grant changes nothing (alwaysAccessible ${where})`, async () => {
      const got: string[] = [];
      for (const current of cases) {
        const target = await scene(outsider, nested, current.task ?? {});
        const before = await snapshot(target);
        session.token = outsider.token;
        const result = await outcome(() => current.run(target));
        const changed = (await snapshot(target)) !== before;
        if (changed || result.ok !== false) {
          got.push(`${current.name}: changed=${changed} ${JSON.stringify(result)}`);
        }
      }
      assert.deepEqual(got, []);
    });
  }

  it("a creator with review and admin grants gets the writes that need them", async () => {
    const needsMore = ["delete", "undo delete", "undo complete", "reopen completed", "review", "delete completed", "delete completed history"];
    const refused: string[] = [];
    for (const current of cases.filter((c) => needsMore.includes(c.name))) {
      const target = await scene(holder, false, current.task ?? {});
      await prisma.folderRole.updateMany({
        where: { folderId: target.folderId, roleId },
        data: { canReview: true, canAdmin: true },
      });
      const before = await snapshot(target);
      session.token = holder.token;
      const result = await outcome(() => current.run(target));
      if ((await snapshot(target)) === before) {
        refused.push(`${current.name}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(refused, []);
  });

  it("a creator who holds a grant still gets the writes the grant allows", async () => {
    // These need review or folder-admin here, which a claim grant does not give.
    const reviewerOnly = new Set(["delete", "undo delete", "undo complete", "reopen completed", "review", "delete completed", "delete completed history"]);
    const refused: string[] = [];
    for (const current of cases.filter((c) => !reviewerOnly.has(c.name))) {
      const target = await scene(holder, false, current.task ?? {});
      const before = await snapshot(target);
      session.token = holder.token;
      const result = await outcome(() => current.run(target));
      if ((await snapshot(target)) === before) {
        refused.push(`${current.name}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(refused, []);
  });
});
