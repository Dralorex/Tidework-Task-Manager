/**
 * For every action that takes a folder, task, comment, or checklist id: an id
 * the caller cannot see must answer exactly like an id that does not exist.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, pageText, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `oracle_${Date.now()}`;
const MISSING = "no-such-id";

type Target = {
  folderId: string;
  taskId: string;
  commentId: string;
  itemId: string;
  tagId: string;
};

/** The whole answer, whether it was returned or thrown. */
async function answer(run: () => Promise<unknown>) {
  try {
    return { returned: await run() };
  } catch (error) {
    const thrown = error as { name?: string; message?: string; digest?: string };
    return { thrown: { name: thrown.name, message: thrown.message, digest: thrown.digest } };
  }
}

describe("hidden and missing ids answer identically", { skip: skipDb }, async () => {
  const { prisma } = await import("./db");
  const tasks = await import("../app/actions/tasks");
  const roles = await import("../app/actions/roles");
  const comments = await import("../app/actions/task-comments");
  const detail = await import("../app/actions/task-detail");
  const remainder = await import("../app/actions/plan-remainder");
  const calendar = await import("../app/actions/calendar");
  const templates = await import("../app/actions/folder-templates");

  let owner: Awaited<ReturnType<typeof makeUser>>;
  const outsiders = new Map<string, Awaited<ReturnType<typeof makeUser>>>();
  let workspaceId = "";
  let openFolderId = "";
  let openTaskId = "";
  let roleId = "";
  let count = 0;

  before(async () => {
    owner = await makeUser(stamp);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: { create: { userId: owner.id, role: "OWNER" } },
      },
    });
    workspaceId = workspace.id;
    roleId = (await prisma.workspaceRole.create({ data: { workspaceId, name: "Insiders" } })).id;
    for (const [label, role] of [
      ["member", "MEMBER"],
      ["editor", "EDITOR"],
      ["stranger", null],
    ] as const) {
      const user = await makeUser(`${stamp}_${label}`);
      outsiders.set(label, user);
      if (role) await prisma.membership.create({ data: { workspaceId, userId: user.id, role } });
    }
    openFolderId = (await prisma.folder.create({ data: { workspaceId, name: "Open" } })).id;
    openTaskId = (
      await prisma.task.create({
        data: { workspaceId, folderId: openFolderId, name: "Open task", createdById: owner.id },
      })
    ).id;
  });

  after(async () => {
    session.token = "";
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({
      where: { id: { in: [owner.id, ...[...outsiders.values()].map((u) => u.id)] } },
    });
    await prisma.$disconnect();
  });

  /** A fresh hidden folder and task, so one case cannot change the next. */
  async function hidden(task: Record<string, unknown> = {}, folder: Record<string, unknown> = {}) {
    count += 1;
    const folderRow = await prisma.folder.create({
      data: {
        workspaceId,
        name: `Secret ${count}`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: { roleId, canView: true, canClaim: true, canReview: true, canAdmin: true },
        },
        ...folder,
      },
    });
    const tag = await prisma.tag.create({
      data: { workspaceId, name: `secret-tag-${count}`, isPublic: true, creatorId: owner.id },
    });
    const taskRow = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folderRow.id,
        name: `Secret task ${count}`,
        createdById: owner.id,
        tags: { create: { tagId: tag.id } },
        checklistItems: { create: { label: "secret step" } },
        comments: { create: { authorId: owner.id, body: "secret comment" } },
        ...task,
      },
      include: { checklistItems: true, comments: true },
    });
    return {
      folderId: folderRow.id,
      taskId: taskRow.id,
      commentId: taskRow.comments[0]!.id,
      itemId: taskRow.checklistItems[0]!.id,
      tagId: tag.id,
    };
  }

  const missing = (real: Target): Target => ({
    folderId: MISSING,
    taskId: MISSING,
    commentId: MISSING,
    itemId: MISSING,
    tagId: real.tagId,
  });

  const snapshot = async (target: Target) =>
    JSON.stringify([
      await prisma.folder.findUnique({
        where: { id: target.folderId },
        include: { requiredRoles: true, children: true },
      }),
      await prisma.task.findMany({
        where: { folderId: target.folderId },
        include: { comments: true, checklistItems: true, tags: true },
        orderBy: { id: "asc" },
      }),
    ]);

  type Case = {
    name: string;
    run: (t: Target) => Promise<unknown>;
    task?: Record<string, unknown>;
    folder?: Record<string, unknown>;
    /** The action answers "ok" to everyone, so an owner answers the same. */
    silent?: boolean;
  };

  const inFolder = (extra: Record<string, string> = {}) => (t: Target) =>
    form({ workspaceId, folderId: t.folderId, ...extra });
  const onTask = (extra: Record<string, string> = {}) => (t: Target) =>
    form({ workspaceId, taskId: t.taskId, ...extra });
  const action =
    (
      fn: (prev: null, data: FormData) => Promise<unknown>,
      data: (t: Target) => FormData,
    ) =>
    (t: Target) =>
      fn(null, data(t));

  const claimed = () => ({ status: "CLAIMED", assigneeId: owner.id });
  const done = () => ({ status: "DONE", completedAt: new Date(), assigneeId: owner.id });

  const cases = (): Case[] => [
    { name: "createFolder under it", run: action(tasks.createFolderAction, (t) => form({ workspaceId, parentId: t.folderId, name: "Sub" })) },
    { name: "createFolder under it, archived", folder: { archivedAt: new Date() }, run: action(tasks.createFolderAction, (t) => form({ workspaceId, parentId: t.folderId, name: "Sub" })) },
    { name: "renameFolder", run: action(tasks.renameFolderAction, inFolder({ name: "New" })) },
    { name: "moveFolder source", run: action(tasks.moveFolderAction, inFolder({ parentId: "" })) },
    { name: "moveFolder destination", run: action(tasks.moveFolderAction, (t) => form({ workspaceId, folderId: openFolderId, parentId: t.folderId })) },
    { name: "moveTaskToFolder task", run: action(tasks.moveTaskToFolderAction, (t) => form({ workspaceId, taskId: t.taskId, folderId: openFolderId })) },
    { name: "moveTaskToFolder destination", run: action(tasks.moveTaskToFolderAction, (t) => form({ workspaceId, taskId: openTaskId, folderId: t.folderId })) },
    { name: "deleteFolder", run: action(tasks.deleteFolderAction, inFolder()) },
    { name: "archiveFolder", run: action(tasks.archiveFolderAction, inFolder()) },
    { name: "unarchiveFolder", folder: { archivedAt: new Date() }, run: action(tasks.unarchiveFolderAction, inFolder()) },
    { name: "createTask", run: action(tasks.createTaskAction, inFolder({ name: "New task" })) },
    { name: "createTask, archived folder", folder: { archivedAt: new Date() }, run: action(tasks.createTaskAction, inFolder({ name: "New task" })) },
    { name: "assignTask", run: action(tasks.assignTaskAction, onTask({ assignTo: owner.id })) },
    { name: "claimTask", run: action(tasks.claimTaskAction, onTask()) },
    { name: "unclaimTask", task: claimed(), run: action(tasks.unclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "forceUnclaimTask", task: claimed(), run: action(tasks.forceUnclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "updateTask", run: action(tasks.updateTaskAction, onTask({ name: "Renamed", priority: "HIGH" })) },
    { name: "deleteTask", run: action(tasks.deleteTaskAction, onTask()) },
    { name: "undoDeleteTask", task: { deletedAt: new Date() }, run: action(tasks.undoDeleteTaskAction, onTask()) },
    { name: "completeOwnTask", task: claimed(), run: action(tasks.completeOwnTaskAction, onTask()) },
    { name: "completeTask", task: claimed(), run: action(tasks.completeTaskAction, onTask({ comment: "done" })) },
    { name: "undoCompleteTask", task: done(), run: action(tasks.undoCompleteTaskAction, onTask()) },
    { name: "reopenCompletedTask", task: done(), run: action(tasks.reopenCompletedTaskAction, onTask()) },
    { name: "reviewTask", task: { status: "IN_REVIEW", assigneeId: owner.id }, run: action(tasks.reviewTaskAction, onTask({ decision: "approve" })) },
    { name: "addChecklistItem", run: action(tasks.addChecklistItemAction, onTask({ label: "step" })) },
    { name: "toggleChecklistItem", run: action(tasks.toggleChecklistItemAction, (t) => form({ workspaceId, taskId: t.taskId, itemId: t.itemId })) },
    { name: "addPrivateTag", task: claimed(), run: action(tasks.addPrivateTagAction, onTask({ name: "mine" })) },
    { name: "addPublicTag", run: action(tasks.addPublicTagAction, onTask({ name: "public" })) },
    { name: "removeTaskTag", run: action(tasks.removeTaskTagAction, (t) => form({ workspaceId, taskId: t.taskId, tagId: t.tagId })) },
    { name: "setFolderRoles", run: action(roles.setFolderRolesAction, inFolder({ access: "all", expectedUpdatedAt: new Date().toISOString() })) },
    { name: "setFolderRolePermissions", run: action(roles.setFolderRolePermissionsAction, inFolder({ expectedUpdatedAt: new Date().toISOString() })) },
    { name: "markRoleActivitySeen", silent: true, run: action(roles.markRoleActivitySeenAction, inFolder()) },
    { name: "postTaskComment", run: action(comments.postTaskCommentAction, onTask({ body: "hi" })) },
    { name: "editTaskComment", run: action(comments.editTaskCommentAction, (t) => form({ commentId: t.commentId, body: "changed" })) },
    { name: "deleteTaskComment", run: action(comments.deleteTaskCommentAction, (t) => form({ commentId: t.commentId })) },
    { name: "markTaskDiscussionRead", run: (t) => comments.markTaskDiscussionReadAction(t.taskId) },
    { name: "loadTaskDetail", run: (t) => detail.loadTaskDetailAction(t.taskId) },
    { name: "loadOlderTaskComments", run: (t) => detail.loadOlderTaskCommentsAction(t.taskId, { createdAt: new Date().toISOString(), id: "zzz" }) },
    { name: "deleteCompletedTasks", task: done(), run: action(remainder.deleteCompletedTasksAction, inFolder()) },
    { name: "deleteCompletedHistory", task: done(), run: action(remainder.deleteCompletedHistoryAction, inFolder()) },
    { name: "applyFolderTemplate under it", run: action(templates.applyFolderTemplateAction, (t) => form({ workspaceId, parentId: t.folderId, templateId: MISSING })) },
    { name: "calendar move task", run: (t) => calendar.moveCalendarItemAction("task", t.taskId, "2027-01-05") },
  ];

  // Without this, a case could pass because both calls fail on bad input
  // before any permission is checked.
  it("sends inputs that reach the permission check: an owner is answered differently", async () => {
    const same: string[] = [];
    for (const current of cases().filter((c) => !c.silent)) {
      const real = await hidden(current.task, current.folder);
      session.token = owner.token;
      const forMissing = await answer(() => current.run(missing(real)));
      const forReal = await answer(() => current.run(real));
      if (JSON.stringify(forReal) === JSON.stringify(forMissing)) {
        same.push(`${current.name}: ${JSON.stringify(forReal)}`);
      }
    }
    assert.deepEqual(same, []);
  });

  for (const who of ["member", "editor", "stranger"]) {
    it(`for a ${who} who cannot see the folder`, async () => {
      const failures: string[] = [];
      for (const current of cases()) {
        const real = await hidden(current.task, current.folder);
        const before = await snapshot(real);
        session.token = outsiders.get(who)!.token;
        const forHidden = await answer(() => current.run(real));
        const forMissing = await answer(() => current.run(missing(real)));
        try {
          assert.deepStrictEqual(forHidden, forMissing);
        } catch {
          failures.push(
            `${current.name}: hidden=${JSON.stringify(forHidden)} missing=${JSON.stringify(forMissing)}`,
          );
        }
        assert.doesNotMatch(JSON.stringify(forHidden), /secret/i, current.name);
        assert.equal(await snapshot(real), before, `${current.name} changed hidden data`);
      }
      assert.deepEqual(failures, []);
    });
  }

  // Pages read ids from the address bar, so a typed id must not reveal anything.
  const pageLoads: Array<[string, "folder" | "task", "workspace" | "completed"]> = [
    ["workspace page ?folder=", "folder", "workspace"],
    ["workspace page ?task=", "task", "workspace"],
    ["completed delete page ?folder=", "folder", "completed"],
  ];
  for (const [name, param, which] of pageLoads) {
    it(`${name} answers hidden like missing`, async () => {
      const { default: Page } =
        which === "workspace"
          ? await import("../app/app/w/[workspaceId]/page")
          : await import("../app/app/w/[workspaceId]/completed/delete/page");
      const real = await hidden({ status: "DONE", completedAt: new Date() });
      const id = param === "folder" ? real.folderId : real.taskId;
      const load = async (value: string) => {
        const result = await answer(async () =>
          pageText(
            await Page({
              params: Promise.resolve({ workspaceId }),
              searchParams: Promise.resolve({ [param]: value }),
            }),
          ),
        );
        // The typed id may be echoed back and each render stamps its own time.
        // Nothing else may differ.
        return JSON.stringify(result)
          .replaceAll(value, "<typed id>")
          .replace(/(listVersion[^0-9]*)[0-9]+/g, "$1<time>");
      };
      for (const [who, user] of outsiders) {
        session.token = user.token;
        const forHidden = await load(id);
        assert.equal(forHidden, await load(MISSING), who);
        assert.doesNotMatch(forHidden, /secret/i, who);
      }
    });
  }

  const alerts = [
    ["TASK_ASSIGNED", "with its task id"],
    ["TASK_APPROVED", "with its task id"],
    ["DEADLINE_SOON", "with its task id"],
    ["TASK_REOPENED", "legacy, no task id"],
    ["TASK_MENTION", "legacy, no meta"],
    ["WEEKLY_DIGEST", "carrying a task id under another type"],
  ] as const;

  async function alert(userId: string, type: string, shape: string, taskId: string) {
    await prisma.notification.create({
      data: {
        userId,
        type: type as "TASK_ASSIGNED",
        title: "secret title",
        body: "secret body",
        meta:
          shape === "legacy, no meta"
            ? null
            : JSON.stringify(
                shape === "legacy, no task id" ? { workspaceId } : { workspaceId, taskId },
              ),
      },
    });
  }

  it("the dashboard answers hidden like missing", async () => {
    const { default: Dashboard } = await import("../app/app/page");
    const real = await hidden();
    for (const [who, user] of outsiders) {
      session.token = user.token;
      for (const [type, shape] of alerts) {
        const load = async (taskId: string) => {
          await prisma.notification.deleteMany({ where: { userId: user.id } });
          await alert(user.id, type, shape, taskId);
          const text = pageText(await Dashboard());
          assert.match(text, /Task update/, `${who} ${type}`);
          // Row ids and timestamps differ between loads; nothing else may.
          return text
            .replaceAll(/c[a-z0-9]{24}/g, "<id>")
            .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
        };
        const forHidden = await load(real.taskId);
        assert.doesNotMatch(forHidden, /secret/i, `${who} ${type} ${shape}`);
        assert.equal(forHidden, await load(MISSING), `${who} ${type} ${shape}`);
      }
      await prisma.notification.deleteMany({ where: { userId: user.id } });
    }
  });

  it("the dashboard does show the copy to someone who can see the folder", async () => {
    const { default: Dashboard } = await import("../app/app/page");
    const real = await hidden();
    session.token = owner.token;
    await alert(owner.id, "TASK_ASSIGNED", "with its task id", real.taskId);
    const text = pageText(await Dashboard());
    assert.match(text, /secret title/);
    assert.match(text, /secret body/);
    await prisma.notification.deleteMany({ where: { userId: owner.id } });
  });
});
