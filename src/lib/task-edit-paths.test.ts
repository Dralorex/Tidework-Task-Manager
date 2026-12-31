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

mock.module("next/navigation", {
  namedExports: {
    redirect: (url: string) => {
      const error = new Error("NEXT_REDIRECT") as Error & { digest: string };
      error.digest = `NEXT_REDIRECT;replace;${url};307;`;
      throw error;
    },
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

  it("status flip between check and write does not land assign, claim, or complete", async () => {
    const { claimTaskAction, completeTaskAction } = await import(
      "../app/actions/tasks"
    );
    const assigned = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(workspaceAdmin);
    const originalTx = prisma.$transaction.bind(prisma);
    prisma.$transaction = (async (...args: Parameters<typeof originalTx>) => {
      await prisma.task.update({
        where: { id: assigned.id },
        data: { status: "CLAIMED", assigneeId: claimMember.userId },
      });
      return originalTx(...args);
    }) as unknown as typeof prisma.$transaction;
    try {
      const result = await assignTaskAction(
        null,
        form({
          workspaceId,
          taskId: assigned.id,
          assignTo: claimMember.userId,
        }),
      );
      assert.equal(result.ok, false);
    } finally {
      prisma.$transaction = originalTx;
    }
    const afterAssign = await prisma.task.findUniqueOrThrow({
      where: { id: assigned.id },
    });
    assert.equal(afterAssign.status, "CLAIMED");

    const claimable = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const original = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.task.update({
        where: { id: claimable.id },
        data: { status: "DONE", completedAt: new Date() },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const claimed = await claimTaskAction(
        null,
        form({ workspaceId, taskId: claimable.id }),
      );
      assert.equal(claimed.ok, false);
    } finally {
      prisma.task.updateMany = original;
    }
    const afterClaim = await prisma.task.findUniqueOrThrow({
      where: { id: claimable.id },
    });
    assert.equal(afterClaim.status, "DONE");
    assert.equal(afterClaim.assigneeId, null);

    const completable = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
      assigneeId: claimMember.userId,
      status: "CLAIMED",
    });
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.task.update({
        where: { id: completable.id },
        data: { status: "DONE", completedAt: new Date() },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const completed = await completeTaskAction(
        null,
        form({
          workspaceId,
          taskId: completable.id,
          comment: "done",
        }),
      );
      assert.equal(completed.ok, false);
    } finally {
      prisma.task.updateMany = original;
    }
    const afterComplete = await prisma.task.findUniqueOrThrow({
      where: { id: completable.id },
    });
    assert.equal(afterComplete.status, "DONE");
    assert.equal(afterComplete.completionComment, null);
  });

  it("double approve of a recurring task spawns one next occurrence", async () => {
    const { reviewTaskAction } = await import("../app/actions/tasks");
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-recur-review`,
        createdById: claimMember.userId,
        assigneeId: claimMember.userId,
        status: "IN_REVIEW",
        completionComment: "ready",
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
        recurrenceWeekDays: "0,1,2,3,4,5,6",
      },
    });
    await prisma.task.update({
      where: { id: task.id },
      data: { recurrenceSeriesId: task.id },
    });
    asActor(workspaceAdmin);
    const [first, second] = await Promise.all([
      reviewTaskAction(
        null,
        form({ workspaceId, taskId: task.id, decision: "approve" }),
      ),
      reviewTaskAction(
        null,
        form({ workspaceId, taskId: task.id, decision: "approve" }),
      ),
    ]);
    assert.equal(first.ok || second.ok, true);
    const spawned = await prisma.task.count({
      where: {
        workspaceId,
        recurrenceSeriesId: task.id,
        id: { not: task.id },
        deletedAt: null,
      },
    });
    assert.equal(spawned, 1);
  });

  it("status flip between check and write does not land delete, unclaim, review, checklist, tags, or calendar", async () => {
    const {
      deleteTaskAction,
      unclaimTaskAction,
      reviewTaskAction,
      forceUnclaimTaskAction,
      undoCompleteTaskAction,
      reopenCompletedTaskAction,
      removeTaskTagAction,
    } = await import("../app/actions/tasks");

    async function flipDuringWrite(taskId: string, run: () => Promise<{ ok: boolean }>) {
      const original = prisma.$transaction.bind(prisma);
      const originalUpdate = prisma.task.updateMany.bind(prisma.task);
      prisma.task.updateMany = (async (args: Parameters<typeof originalUpdate>[0]) => {
        await prisma.task.update({
          where: { id: taskId },
          data: { status: "DONE", completedAt: new Date() },
        });
        return originalUpdate(args);
      }) as unknown as typeof prisma.task.updateMany;
      prisma.$transaction = (async (fn: unknown, opts?: unknown) => {
        await prisma.task.update({
          where: { id: taskId },
          data: { status: "DONE", completedAt: new Date() },
        });
        return original(fn as never, opts as never);
      }) as unknown as typeof prisma.$transaction;
      try {
        return await run();
      } finally {
        prisma.task.updateMany = originalUpdate;
        prisma.$transaction = original;
      }
    }

    asActor(claimMember);
    const deletable = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const deleted = await flipDuringWrite(deletable.id, () =>
      deleteTaskAction(null, form({ workspaceId, taskId: deletable.id })),
    );
    assert.equal(deleted.ok, false);
    assert.equal(
      (await prisma.task.findUniqueOrThrow({ where: { id: deletable.id } })).deletedAt,
      null,
    );

    const claimed = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
      assigneeId: claimMember.userId,
      status: "CLAIMED",
    });
    const unclaimed = await flipDuringWrite(claimed.id, () =>
      unclaimTaskAction(null, form({ workspaceId, taskId: claimed.id })),
    );
    assert.equal(unclaimed.ok, false);
    assert.equal(
      (await prisma.task.findUniqueOrThrow({ where: { id: claimed.id } })).assigneeId,
      claimMember.userId,
    );

    asActor(workspaceAdmin);
    const reviewable = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
      assigneeId: claimMember.userId,
      status: "IN_REVIEW",
    });
    await prisma.task.update({
      where: { id: reviewable.id },
      data: { completionComment: "ready" },
    });
    const reviewed = await flipDuringWrite(reviewable.id, () =>
      reviewTaskAction(
        null,
        form({ workspaceId, taskId: reviewable.id, decision: "approve" }),
      ),
    );
    assert.equal(reviewed.ok, false);

    const forced = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
      assigneeId: claimMember.userId,
      status: "CLAIMED",
    });
    const forceUnclaimed = await flipDuringWrite(forced.id, () =>
      forceUnclaimTaskAction(null, form({ workspaceId, taskId: forced.id })),
    );
    assert.equal(forceUnclaimed.ok, false);

    const completed = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-undo-race`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
        completedById: claimMember.userId,
        completedFromStatus: "CLAIMED",
        assigneeId: claimMember.userId,
      },
    });
    const originalUpdate = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof originalUpdate>[0]) => {
      await prisma.task.update({
        where: { id: completed.id },
        data: { status: "CLAIMED", completedAt: null },
      });
      return originalUpdate(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      asActor(workspaceAdmin);
      const undone = await undoCompleteTaskAction(
        null,
        form({ workspaceId, taskId: completed.id }),
      );
      assert.equal(undone.ok, false);
    } finally {
      prisma.task.updateMany = originalUpdate;
    }

    const reopenable = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-reopen-race`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    prisma.task.updateMany = (async (args: Parameters<typeof originalUpdate>[0]) => {
      await prisma.task.update({
        where: { id: reopenable.id },
        data: { status: "CLAIMED", completedAt: null },
      });
      return originalUpdate(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const reopened = await reopenCompletedTaskAction(
        null,
        form({ workspaceId, taskId: reopenable.id }),
      );
      assert.equal(reopened.ok, false);
    } finally {
      prisma.task.updateMany = originalUpdate;
    }

    asActor(claimMember);
    const checklistTask = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const checklist = await flipDuringWrite(checklistTask.id, () =>
      addChecklistItemAction(
        null,
        form({ workspaceId, taskId: checklistTask.id, label: "raced" }),
      ),
    );
    assert.equal(checklist.ok, false);
    assert.equal(
      await prisma.taskChecklistItem.count({ where: { taskId: checklistTask.id } }),
      0,
    );

    const tagTask = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const tagged = await flipDuringWrite(tagTask.id, () =>
      addPublicTagAction(
        null,
        form({ workspaceId, taskId: tagTask.id, name: `${stamp}-race-tag` }),
      ),
    );
    assert.equal(tagged.ok, false);
    assert.equal(await prisma.taskTag.count({ where: { taskId: tagTask.id } }), 0);

    const taggedRemove = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const tag = await prisma.tag.create({
      data: {
        workspaceId,
        name: `${stamp}-race-remove`,
        isPublic: true,
        creatorId: claimMember.userId,
      },
    });
    await prisma.taskTag.create({
      data: { taskId: taggedRemove.id, tagId: tag.id },
    });
    const removed = await flipDuringWrite(taggedRemove.id, () =>
      removeTaskTagAction(
        null,
        form({ workspaceId, taskId: taggedRemove.id, tagId: tag.id }),
      ),
    );
    assert.equal(removed.ok, false);
    assert.equal(
      await prisma.taskTag.count({
        where: { taskId: taggedRemove.id, tagId: tag.id },
      }),
      1,
    );

    const calendarTask = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const moved = await flipDuringWrite(calendarTask.id, () =>
      moveCalendarItemAction("task", calendarTask.id, "2026-12-28"),
    );
    assert.equal(moved.ok, false);
  });

  it("membership revoke between check and write does not land the mutation", async () => {
    const task = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const membership = await prisma.membership.findFirstOrThrow({
      where: { workspaceId, userId: claimMember.userId },
    });
    const original = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.membership.update({
        where: { id: membership.id },
        data: { role: "EDITOR" },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          name: "revoked-member",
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

  it("direct concurrent spawn creates one recurrence", async () => {
    const { spawnNextRecurringTask } = await import("./recurrence");
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-direct-spawn`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
        recurrenceWeekDays: "0,1,2,3,4,5,6",
      },
    });
    await prisma.task.update({
      where: { id: task.id },
      data: { recurrenceSeriesId: task.id },
    });
    await Promise.all([
      spawnNextRecurringTask(task.id, "complete"),
      spawnNextRecurringTask(task.id, "complete"),
    ]);
    const spawned = await prisma.task.count({
      where: {
        workspaceId,
        recurrenceSeriesId: task.id,
        id: { not: task.id },
        deletedAt: null,
      },
    });
    assert.equal(spawned, 1);
  });

  it("grant and membership writes bump the version stamp", async () => {
    const { setMemberCustomRolesAction } = await import("../app/actions/roles");
    const owner = await prisma.membership.findFirstOrThrow({
      where: { workspaceId, role: "OWNER" },
    });
    const ownerToken = randomSessionToken();
    await prisma.session.create({
      data: {
        token: ownerToken,
        userId: owner.userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    sessionToken = ownerToken;
    const membership = await prisma.membership.findFirstOrThrow({
      where: { workspaceId, userId: claimMember.userId },
    });
    const beforeMember = membership.updatedAt;
    const extraRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-bump-role` },
    });
    const fd = new FormData();
    fd.set("workspaceId", workspaceId);
    fd.set("memberUserId", claimMember.userId);
    fd.append("roleId", extraRole.id);
    const saved = await setMemberCustomRolesAction(null, fd);
    assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
    const afterMember = await prisma.membership.findUniqueOrThrow({
      where: { id: membership.id },
    });
    assert.ok(afterMember.updatedAt.getTime() > beforeMember.getTime());
    const { setFolderRolePermissionsAction } = await import(
      "../app/actions/roles"
    );
    const folderBefore = await prisma.folder.findUniqueOrThrow({
      where: { id: openFolderId },
    });
    const grantSave = await setFolderRolePermissionsAction(
      null,
      (() => {
        const grantForm = new FormData();
        grantForm.set("workspaceId", workspaceId);
        grantForm.set("folderId", openFolderId);
        grantForm.set("roleId", extraRole.id);
        grantForm.set("canView", "1");
        grantForm.set("canClaim", "1");
        grantForm.set("canReview", "1");
        grantForm.set("canAdmin", "0");
        grantForm.set("expectedUpdatedAt", folderBefore.updatedAt.toISOString());
        return grantForm;
      })(),
    );
    if (!grantSave.ok && grantSave.needsConfirm) {
      const confirmForm = new FormData();
      confirmForm.set("workspaceId", workspaceId);
      confirmForm.set("folderId", openFolderId);
      confirmForm.set("roleId", extraRole.id);
      confirmForm.set("canView", "1");
      confirmForm.set("canClaim", "1");
      confirmForm.set("canReview", "1");
      confirmForm.set("canAdmin", "0");
      confirmForm.set("expectedUpdatedAt", folderBefore.updatedAt.toISOString());
      confirmForm.set("confirmRestrict", grantSave.confirmKey ?? "");
      const confirmed = await setFolderRolePermissionsAction(null, confirmForm);
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(grantSave.ok, true, grantSave.ok ? "" : grantSave.error);
    }
    const folderAfter = await prisma.folder.findUniqueOrThrow({
      where: { id: openFolderId },
    });
    assert.ok(folderAfter.updatedAt.getTime() > folderBefore.updatedAt.getTime());
  });

  it("ancestor flip and custom-role removal between check and write do not land", async () => {
    const parent = await prisma.folder.create({
      data: { workspaceId, name: `${stamp}-ancestor-parent` },
    });
    const child = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: parent.id,
        name: `${stamp}-ancestor-child`,
      },
    });
    const task = await makeTask({
      folderId: child.id,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const original = prisma.task.updateMany.bind(prisma.task);
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.folder.update({
        where: { id: parent.id },
        data: { hideFromUnauthorized: true, updatedAt: new Date() },
      });
      await prisma.folder.update({
        where: { id: child.id },
        data: { updatedAt: new Date() },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          name: "ancestor-flip",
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

    const roleTask = await makeTask({
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    const membership = await prisma.membership.findFirstOrThrow({
      where: { workspaceId, userId: claimMember.userId },
    });
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      await prisma.membershipRole.deleteMany({
        where: { membershipId: membership.id },
      });
      await prisma.membership.update({
        where: { id: membership.id },
        data: { updatedAt: new Date() },
      });
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    try {
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: roleTask.id,
          name: "role-removed",
          description: "",
          priority: "MEDIUM",
        }),
      );
      assert.equal(edited.ok, false);
    } finally {
      prisma.task.updateMany = original;
    }
    const roleStored = await prisma.task.findUniqueOrThrow({
      where: { id: roleTask.id },
    });
    assert.equal(roleStored.name, roleTask.name);
  });

  it("destination grant flip between check and write does not land the move", async () => {
    const dest = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-dest-race`,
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
      folderId: openFolderId,
      createdById: claimMember.userId,
    });
    asActor(claimMember);
    const original = prisma.$transaction.bind(prisma);
    prisma.$transaction = (async (arg: unknown, opts?: unknown) => {
      await prisma.folderRole.deleteMany({ where: { folderId: dest.id } });
      await prisma.folder.update({
        where: { id: dest.id },
        data: { hideFromUnauthorized: true, updatedAt: new Date() },
      });
      return original(arg as never, opts as never);
    }) as typeof prisma.$transaction;
    try {
      const moved = await moveTaskToFolderAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          folderId: dest.id,
        }),
      );
      assert.equal(moved.ok, false);
    } finally {
      prisma.$transaction = original;
    }
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.folderId, openFolderId);
  });

  it("DONE or deleted next occurrence is not recreated", async () => {
    const { spawnNextRecurringTask, nextDueDate } = await import("./recurrence");
    const due = new Date("2026-12-20T12:00:00.000Z");
    const nextDue = nextDueDate(due, "daily", [0, 1, 2, 3, 4, 5, 6], []);
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-done-slot`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
        dueDate: due,
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
        recurrenceWeekDays: "0,1,2,3,4,5,6",
      },
    });
    await prisma.task.update({
      where: { id: task.id },
      data: { recurrenceSeriesId: task.id },
    });
    await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-done-next`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
        dueDate: nextDue,
        recurrenceSeriesId: task.id,
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
      },
    });
    const spawnedDone = await spawnNextRecurringTask(task.id, "complete");
    assert.equal(spawnedDone, null);
    assert.equal(
      await prisma.task.count({
        where: {
          workspaceId,
          recurrenceSeriesId: task.id,
          id: { not: task.id },
          deletedAt: null,
          status: { not: "DONE" },
        },
      }),
      0,
    );

    const deletedParent = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-deleted-slot`,
        createdById: claimMember.userId,
        status: "DONE",
        completedAt: new Date(),
        dueDate: due,
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
        recurrenceWeekDays: "0,1,2,3,4,5,6",
      },
    });
    await prisma.task.update({
      where: { id: deletedParent.id },
      data: { recurrenceSeriesId: deletedParent.id },
    });
    await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-deleted-next`,
        createdById: claimMember.userId,
        status: "OPEN",
        dueDate: nextDue,
        deletedAt: new Date(),
        recurrenceSeriesId: deletedParent.id,
        recurrenceCadence: "daily",
        recurrenceSpawnMode: "complete",
      },
    });
    const spawnedDeleted = await spawnNextRecurringTask(
      deletedParent.id,
      "complete",
    );
    assert.equal(spawnedDeleted, null);
    assert.equal(
      await prisma.task.count({
        where: {
          workspaceId,
          recurrenceSeriesId: deletedParent.id,
          id: { not: deletedParent.id },
          deletedAt: null,
        },
      }),
      0,
    );
  });
});
