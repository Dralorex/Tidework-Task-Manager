import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";

let sessionToken = "";

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) =>
        name === "rowgon_session" && sessionToken
          ? { value: sessionToken }
          : undefined,
      set: () => {},
      delete: () => {},
    }),
    headers: async () => new Headers(),
  },
});

mock.module("next/cache", {
  namedExports: {
    revalidatePath: () => {},
    revalidateTag: () => {},
  },
});

import { prisma } from "./db";

const skipDb = !canSeedTestDatabase();

type AddChecklistItemAction =
  typeof import("../app/actions/tasks").addChecklistItemAction;
type ToggleChecklistItemAction =
  typeof import("../app/actions/tasks").toggleChecklistItemAction;
type AddPublicTagAction = typeof import("../app/actions/tasks").addPublicTagAction;
type AssignTaskAction = typeof import("../app/actions/tasks").assignTaskAction;
type MoveTaskToFolderAction =
  typeof import("../app/actions/tasks").moveTaskToFolderAction;
type MoveCalendarItemAction =
  typeof import("../app/actions/calendar").moveCalendarItemAction;
type UpdateTaskAction = typeof import("../app/actions/tasks").updateTaskAction;

let addChecklistItemAction: AddChecklistItemAction;
let toggleChecklistItemAction: ToggleChecklistItemAction;
let addPublicTagAction: AddPublicTagAction;
let assignTaskAction: AssignTaskAction;
let moveTaskToFolderAction: MoveTaskToFolderAction;
let moveCalendarItemAction: MoveCalendarItemAction;
let updateTaskAction: UpdateTaskAction;

const stamp = `r5p1-${Date.now()}`;

type Actor = {
  userId: string;
  token: string;
};

let workspaceId = "";
let openFolderId = "";
let destFolderId = "";
let viewFolderId = "";
let viewDestFolderId = "";
let hiddenFolderId = "";
let claimMember: Actor;
let viewOnlyMember: Actor;
let viewOnlyEditor: Actor;
let viewOnlyCreator: Actor;
let workspaceAdmin: Actor;
let hiddenMember: Actor;

function asActor(actor: Actor) {
  sessionToken = actor.token;
}

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

function isNotFound(result: { ok: boolean; error?: string } | null) {
  return Boolean(result && !result.ok && /not found/i.test(result.error ?? ""));
}

async function makeMember(
  suffix: string,
  role: "ADMIN" | "EDITOR" | "MEMBER",
  customRoleId?: string,
): Promise<Actor> {
  const user = await prisma.user.create({
    data: { username: `${stamp}-${suffix}`, passwordHash: "test-hash" },
  });
  const membership = await prisma.membership.create({
    data: { workspaceId, userId: user.id, role },
  });
  if (customRoleId) {
    await prisma.membershipRole.create({
      data: { membershipId: membership.id, roleId: customRoleId },
    });
  }
  const token = randomSessionToken();
  await prisma.session.create({
    data: {
      token,
      userId: user.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { userId: user.id, token };
}

async function makeTask(opts: {
  folderId: string;
  createdById: string;
  assigneeId?: string;
  status?: "OPEN" | "CLAIMED" | "IN_REVIEW" | "DONE";
}) {
  return prisma.task.create({
    data: {
      workspaceId,
      folderId: opts.folderId,
      name: `${stamp}-task-${Math.random().toString(16).slice(2)}`,
      createdById: opts.createdById,
      assigneeId: opts.assigneeId,
      status: opts.status ?? "OPEN",
      dueDate: new Date("2026-12-21T12:00:00.000Z"),
    },
  });
}

async function runSix(opts: {
  actor: Actor;
  folderId: string;
  destFolderId: string;
  createdById: string;
  assigneeId?: string;
  expect: "pass" | "rejected" | "not-found";
}) {
  asActor(opts.actor);

  const checklistTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
    assigneeId: opts.assigneeId,
    status: opts.assigneeId ? "CLAIMED" : "OPEN",
  });
  const addItem = await addChecklistItemAction(
    null,
    form({
      workspaceId,
      taskId: checklistTask.id,
      label: "step",
    }),
  );

  const toggleTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
    assigneeId: opts.assigneeId,
    status: opts.assigneeId ? "CLAIMED" : "OPEN",
  });
  const item = await prisma.taskChecklistItem.create({
    data: { taskId: toggleTask.id, label: "toggle me", sortOrder: 0 },
  });
  const toggle = await toggleChecklistItemAction(
    null,
    form({
      workspaceId,
      taskId: toggleTask.id,
      itemId: item.id,
    }),
  );

  const tagTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
  });
  const tag = await addPublicTagAction(
    null,
    form({
      workspaceId,
      taskId: tagTask.id,
      name: `${stamp}-tag`,
    }),
  );

  const assignTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
  });
  const assigned = await assignTaskAction(
    null,
    form({
      workspaceId,
      taskId: assignTask.id,
      assignTo: claimMember.userId,
    }),
  );

  const moveTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
  });
  const moved = await moveTaskToFolderAction(
    null,
    form({
      workspaceId,
      taskId: moveTask.id,
      folderId: opts.destFolderId,
    }),
  );

  const calendarTask = await makeTask({
    folderId: opts.folderId,
    createdById: opts.createdById,
    assigneeId: opts.assigneeId,
  });
  const calendar = await moveCalendarItemAction(
    "task",
    calendarTask.id,
    "2026-12-22",
  );

  const results = [
    ["checklist add", addItem],
    ["checklist toggle", toggle],
    ["add tag", tag],
    ["assign", assigned],
    ["move task", moved],
    ["calendar move", calendar],
  ] as const;

  for (const [name, result] of results) {
    if (opts.expect === "pass") {
      assert.equal(result.ok, true, `${name}: ${result.ok ? "" : result.error}`);
    } else if (opts.expect === "not-found") {
      assert.equal(result.ok, false, `${name} should be not-found`);
      assert.equal(isNotFound(result), true, `${name} should be not-found`);
    } else {
      assert.equal(result.ok, false, `${name} should be rejected`);
      assert.equal(isNotFound(result), false, `${name} should be rejected`);
    }
  }
}

describe("secondary task edit paths", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  before(async () => {
    ({
      addChecklistItemAction,
      toggleChecklistItemAction,
      addPublicTagAction,
      assignTaskAction,
      moveTaskToFolderAction,
      updateTaskAction,
    } = await import("../app/actions/tasks"));
    ({ moveCalendarItemAction } = await import("../app/actions/calendar"));

    const owner = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId: owner.id },
    });
    workspaceId = workspace.id;
    await prisma.membership.create({
      data: { workspaceId, userId: owner.id, role: "OWNER" },
    });

    const claimRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-claim` },
    });
    const viewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-view` },
    });
    const hiddenRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-hidden` },
    });

    claimMember = await makeMember("claim", "MEMBER", claimRole.id);
    viewOnlyMember = await makeMember("view", "MEMBER", viewRole.id);
    viewOnlyEditor = await makeMember("view-editor", "EDITOR", viewRole.id);
    viewOnlyCreator = await makeMember("creator", "MEMBER", viewRole.id);
    workspaceAdmin = await makeMember("admin", "ADMIN");
    hiddenMember = await makeMember("hidden", "MEMBER", hiddenRole.id);

    openFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-open` },
      })
    ).id;
    destFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-dest` },
      })
    ).id;
    viewFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-view`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: [
              {
                roleId: viewRole.id,
                canView: true,
                canClaim: false,
                canReview: false,
                canAdmin: false,
              },
              {
                roleId: claimRole.id,
                canView: true,
                canClaim: true,
                canReview: false,
                canAdmin: false,
              },
            ],
          },
        },
      })
    ).id;
    viewDestFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-view-dest`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: [
              {
                roleId: viewRole.id,
                canView: true,
                canClaim: false,
                canReview: false,
                canAdmin: false,
              },
              {
                roleId: claimRole.id,
                canView: true,
                canClaim: false,
                canReview: false,
                canAdmin: false,
              },
            ],
          },
        },
      })
    ).id;
    hiddenFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-hidden`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: claimRole.id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      })
    ).id;
  });

  after(async () => {
    sessionToken = "";
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
    }
    await prisma.user.deleteMany({
      where: { username: { startsWith: stamp } },
    });
  });

  it("1. view-only non-creator is rejected on all six edit paths", async () => {
    await runSix({
      actor: viewOnlyMember,
      folderId: viewFolderId,
      destFolderId: viewDestFolderId,
      createdById: claimMember.userId,
      expect: "rejected",
    });
  });

  it("2. view-only assignee and view-only editor cannot calendar-move", async () => {
    const assigned = await makeTask({
      folderId: viewFolderId,
      createdById: claimMember.userId,
      assigneeId: viewOnlyMember.userId,
      status: "CLAIMED",
    });
    asActor(viewOnlyMember);
    const assigneeMove = await moveCalendarItemAction(
      "task",
      assigned.id,
      "2026-12-22",
    );
    assert.equal(assigneeMove.ok, false);
    assert.equal(isNotFound(assigneeMove), false);

    const editorTask = await makeTask({
      folderId: viewFolderId,
      createdById: claimMember.userId,
    });
    asActor(viewOnlyEditor);
    const editorMove = await moveCalendarItemAction(
      "task",
      editorTask.id,
      "2026-12-22",
    );
    assert.equal(editorMove.ok, false);
    assert.equal(isNotFound(editorMove), false);
  });

  it("3. claim member, view-only creator, and workspace admin pass all six paths", async () => {
    await runSix({
      actor: claimMember,
      folderId: openFolderId,
      destFolderId: destFolderId,
      createdById: viewOnlyCreator.userId,
      expect: "pass",
    });
    await runSix({
      actor: viewOnlyCreator,
      folderId: viewFolderId,
      destFolderId: destFolderId,
      createdById: viewOnlyCreator.userId,
      expect: "pass",
    });
    await runSix({
      actor: workspaceAdmin,
      folderId: viewFolderId,
      destFolderId: destFolderId,
      createdById: claimMember.userId,
      expect: "pass",
    });
  });

  it("4. no folder view is not-found on all six paths; move without dest claim is rejected", async () => {
    await runSix({
      actor: hiddenMember,
      folderId: hiddenFolderId,
      destFolderId: openFolderId,
      createdById: claimMember.userId,
      expect: "not-found",
    });

    const task = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const moved = await moveTaskToFolderAction(
      null,
      form({
        workspaceId,
        taskId: task.id,
        folderId: viewDestFolderId,
      }),
    );
    assert.equal(moved.ok, false);
    assert.equal(isNotFound(moved), false);
    const still = await prisma.task.findUnique({ where: { id: task.id } });
    assert.equal(still?.folderId, openFolderId);
  });

  it("5. canClaim peer calendar-move of IN_REVIEW or DONE is rejected; creator, reviewer, and admin pass; OPEN claim passes", async () => {
    const reviewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-review` },
    });
    const lockedFolder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-locked-cal`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: reviewRole.id,
              canView: true,
              canClaim: false,
              canReview: true,
              canAdmin: false,
            },
            {
              roleId: (
                await prisma.workspaceRole.findFirstOrThrow({
                  where: { workspaceId, name: `${stamp}-claim` },
                })
              ).id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
            {
              roleId: (
                await prisma.workspaceRole.findFirstOrThrow({
                  where: { workspaceId, name: `${stamp}-view` },
                })
              ).id,
              canView: true,
              canClaim: false,
              canReview: false,
              canAdmin: false,
            },
          ],
        },
      },
    });
    const reviewer = await makeMember("reviewer", "MEMBER", reviewRole.id);
    const reviewTask = await makeTask({
      folderId: lockedFolder.id,
      createdById: viewOnlyCreator.userId,
      assigneeId: claimMember.userId,
      status: "IN_REVIEW",
    });
    const doneTask = await makeTask({
      folderId: lockedFolder.id,
      createdById: viewOnlyCreator.userId,
      status: "DONE",
    });
    asActor(claimMember);
    const peerReview = await moveCalendarItemAction("task", reviewTask.id, "2026-12-23");
    const peerDone = await moveCalendarItemAction("task", doneTask.id, "2026-12-23");
    assert.equal(peerReview.ok, false);
    assert.equal(peerDone.ok, false);

    asActor(viewOnlyCreator);
    const creatorMove = await moveCalendarItemAction("task", reviewTask.id, "2026-12-24");
    assert.equal(creatorMove.ok, true, creatorMove.ok ? "" : creatorMove.error);

    asActor(reviewer);
    const reviewerMove = await moveCalendarItemAction("task", doneTask.id, "2026-12-24");
    assert.equal(reviewerMove.ok, true, reviewerMove.ok ? "" : reviewerMove.error);

    const adminTask = await makeTask({
      folderId: lockedFolder.id,
      createdById: viewOnlyCreator.userId,
      status: "DONE",
    });
    asActor(workspaceAdmin);
    const adminMove = await moveCalendarItemAction("task", adminTask.id, "2026-12-24");
    assert.equal(adminMove.ok, true, adminMove.ok ? "" : adminMove.error);

    const openTask = await makeTask({
      folderId: openFolderId,
      createdById: viewOnlyCreator.userId,
      status: "OPEN",
    });
    asActor(claimMember);
    const openMove = await moveCalendarItemAction("task", openTask.id, "2026-12-24");
    assert.equal(openMove.ok, true, openMove.ok ? "" : openMove.error);

    const claimed = await makeTask({
      folderId: lockedFolder.id,
      createdById: viewOnlyCreator.userId,
      assigneeId: viewOnlyCreator.userId,
      status: "CLAIMED",
    });
    asActor(claimMember);
    const claimedPeer = await moveCalendarItemAction("task", claimed.id, "2026-12-25");
    assert.equal(claimedPeer.ok, false);
  });

  it("claimed peer cannot edit, drag, checklist, or tag", async () => {
    const claimed = await makeTask({
      folderId: viewFolderId,
      createdById: viewOnlyCreator.userId,
      assigneeId: viewOnlyCreator.userId,
      status: "CLAIMED",
    });
    asActor(claimMember);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        name: "peer-edit",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const checklist = await addChecklistItemAction(
      null,
      form({ workspaceId, taskId: claimed.id, label: "peer-step" }),
    );
    assert.equal(checklist.ok, false);
    const tagged = await addPublicTagAction(
      null,
      form({ workspaceId, taskId: claimed.id, name: `${stamp}-peer-tag` }),
    );
    assert.equal(tagged.ok, false);
    const moved = await moveTaskToFolderAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        folderId: destFolderId,
      }),
    );
    assert.equal(moved.ok, false);
    const dragged = await moveCalendarItemAction("task", claimed.id, "2026-12-26");
    assert.equal(dragged.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: claimed.id } });
    assert.equal(stored.name, claimed.name);
    assert.equal(stored.folderId, viewFolderId);
    assert.equal(await prisma.taskChecklistItem.count({ where: { taskId: claimed.id } }), 0);
  });

  it("status flip between check and write does not land the mutation", async () => {
    const task = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const original = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.task.update({
        where: { id: task.id },
        data: { status: "DONE", completedAt: new Date() },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          name: "raced-name",
          description: "",
          priority: "MEDIUM",
        }),
      );
      assert.equal(edited.ok, false);
    } finally {
      prisma.task.updateMany = original;
    }
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.name, task.name);
    assert.equal(stored.status, "DONE");
  });

  it("grant revoke between check and write does not land the mutation", async () => {
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-revoke-race`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: (
              await prisma.workspaceRole.findFirstOrThrow({
                where: { workspaceId, name: `${stamp}-claim` },
              })
            ).id,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const task = await makeTask({
      folderId: folder.id,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const original = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.folderRole.deleteMany({ where: { folderId: folder.id } });
      await prisma.folder.update({
        where: { id: folder.id },
        data: { hideFromUnauthorized: true },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          name: "revoked-name",
          description: "",
          priority: "MEDIUM",
        }),
      );
      assert.equal(edited.ok, false);
    } finally {
      prisma.task.updateMany = original;
    }
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.name, task.name);
  });
});
