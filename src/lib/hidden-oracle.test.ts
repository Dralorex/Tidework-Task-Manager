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

  const HIDDEN = { title: "Task update", body: "This task is no longer available." };
  // Each shape is [type, meta]; meta is built from the id the alert points at.
  const alerts: Array<[string, string, (taskId: string) => string | null]> = [
    ["TASK_ASSIGNED", "with its task id", (taskId) => JSON.stringify({ workspaceId, taskId })],
    ["TASK_APPROVED", "with its task id", (taskId) => JSON.stringify({ workspaceId, taskId })],
    ["DEADLINE_SOON", "with its task id", (taskId) => JSON.stringify({ workspaceId, taskId })],
    ["TASK_REOPENED", "no task id", () => JSON.stringify({ workspaceId })],
    ["TASK_MENTION", "no meta", () => null],
    ["WEEKLY_DIGEST", "a task id under a non-task type", (taskId) => JSON.stringify({ workspaceId, taskId })],
    ["TASK_NOTE", "unknown type, task id", (taskId) => JSON.stringify({ workspaceId, taskId })],
    ["REVIEW_REQUEST", "unknown type, no task id", () => JSON.stringify({ workspaceId })],
    ["REVIEW_REQUEST", "unknown type, no meta", () => null],
    ["REVIEW_REQUEST", "unknown type, empty meta", () => "{}"],
    ["TASK_ASSIGNED", "empty meta", () => "{}"],
    ["TASK_ASSIGNED", "broken meta", (taskId) => `{"taskId":"${taskId}"`],
    ["WEEKLY_DIGEST", "broken meta", (taskId) => `{"taskId":"${taskId}"`],
    ["ROLE_CHANGED", "meta that is not an object", (taskId) => JSON.stringify([taskId])],
    ["WORKSPACE_INVITE", "a task id that is not a string", (taskId) => JSON.stringify({ taskId: [taskId] })],
  ];
  // Valid JSON that is not an object, under types whose page reads a meta field.
  for (const type of ["WORKSPACE_INVITE", "FRIEND_REQUEST", "BIRTHDAY_SHARE_PROMPT", "TASK_ASSIGNED"]) {
    for (const shape of ["null", "123", '"x"']) {
      alerts.push([type, `meta ${shape}`, () => shape]);
    }
  }
  // Objects whose fields are the wrong type: these reach database lookups.
  for (const [type, shape] of [
    ["WORKSPACE_INVITE", '{"token":123}'],
    ["FRIEND_REQUEST", '{"friendshipId":{}}'],
    ["BIRTHDAY_SHARE_PROMPT", '{"viewerId":123,"kind":"friend"}'],
    ["BIRTHDAY_SHARE_PROMPT", '{"workspaceId":["x"],"kind":"workspace"}'],
    ["BIRTHDAY_SHARE_PROMPT", '{"viewerId":123}'],
    ["WORKSPACE_BIRTHDAY_REQUEST", '{"requestId":["x"]}'],
  ]) {
    alerts.push([type, `meta ${shape}`, () => shape]);
  }

  function alert(userId: string, type: string, meta: string | null) {
    return prisma.notification.create({
      data: { userId, type, title: "secret title", body: "secret body", meta },
    });
  }

  /** Row ids and timestamps differ between loads; nothing else may. */
  const stable = (text: string) =>
    text
      .replaceAll(/c[a-z0-9]{24}/g, "<id>")
      .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");

  const screens = async () => {
    const { default: Dashboard } = await import("../app/app/page");
    const { default: Notifications } = await import("../app/app/notifications/page");
    return {
      dashboard: async () => pageText(await Dashboard()),
      notifications: async () => pageText(await Notifications()),
    };
  };

  for (const screen of ["dashboard", "notifications"] as const) {
    it(`the ${screen} page and badge answer hidden like missing`, async () => {
      const load = (await screens())[screen];
      const { getNavBadgeCounts } = await import("./nav-badges");
      const real = await hidden();
      for (const [who, user] of outsiders) {
        session.token = user.token;
        for (const [type, shape, meta] of alerts) {
          const label = `${who} ${type}, ${shape}`;
          const view = async (taskId: string) => {
            await prisma.notification.deleteMany({ where: { userId: user.id } });
            await alert(user.id, type, meta(taskId));
            const text = await load();
            assert.match(text, new RegExp(HIDDEN.title), label);
            assert.match(text, new RegExp(HIDDEN.body.replace(".", "\\.")), label);
            return { text: stable(text), badge: await getNavBadgeCounts(user.id) };
          };
          const forHidden = await view(real.taskId);
          assert.doesNotMatch(forHidden.text, /secret (title|body|task)/i, label);
          assert.deepEqual(forHidden, await view(MISSING), label);
        }
        await prisma.notification.deleteMany({ where: { userId: user.id } });
      }
    });

    it(`the ${screen} page does show the copy to someone who can see the folder`, async () => {
      const load = (await screens())[screen];
      const real = await hidden();
      session.token = owner.token;
      await prisma.notification.deleteMany({ where: { userId: owner.id } });
      await alert(owner.id, "TASK_ASSIGNED", JSON.stringify({ workspaceId, taskId: real.taskId }));
      const text = await load();
      assert.match(text, /secret title/);
      assert.match(text, /secret body/);
      await prisma.notification.deleteMany({ where: { userId: owner.id } });
    });
  }

  it("alerts that carry no task keep their own words", async () => {
    const load = await screens();
    const user = outsiders.get("member")!;
    session.token = user.token;
    for (const [type, meta] of [
      ["ROLE_CHANGED", JSON.stringify({ workspaceId, role: "MEMBER" })],
      ["WEEKLY_DIGEST", JSON.stringify({ overdue: 0 })],
    ] as const) {
      await prisma.notification.deleteMany({ where: { userId: user.id } });
      await prisma.notification.create({
        data: { userId: user.id, type, title: `${type} title`, body: `${type} body`, meta },
      });
      for (const view of [load.dashboard, load.notifications]) {
        const text = await view();
        assert.match(text, new RegExp(`${type} title`));
        assert.match(text, new RegExp(`${type} body`));
      }
    }
    await prisma.notification.deleteMany({ where: { userId: user.id } });
  });
});
