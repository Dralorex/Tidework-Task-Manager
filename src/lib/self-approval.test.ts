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
const stamp = `r7p1-${Date.now()}`;

type ClaimTaskAction = typeof import("../app/actions/tasks").claimTaskAction;
type CompleteTaskAction = typeof import("../app/actions/tasks").completeTaskAction;
type CompleteOwnTaskAction =
  typeof import("../app/actions/tasks").completeOwnTaskAction;
type ReviewTaskAction = typeof import("../app/actions/tasks").reviewTaskAction;
type CreateTaskAction = typeof import("../app/actions/tasks").createTaskAction;
type MoveTaskToFolderAction =
  typeof import("../app/actions/tasks").moveTaskToFolderAction;

let claimTaskAction: ClaimTaskAction;
let completeTaskAction: CompleteTaskAction;
let completeOwnTaskAction: CompleteOwnTaskAction;
let reviewTaskAction: ReviewTaskAction;
let createTaskAction: CreateTaskAction;
let moveTaskToFolderAction: MoveTaskToFolderAction;

type Actor = { userId: string; token: string };

let workspaceId = "";
let folderId = "";
let owner: Actor;
let reviewerA: Actor;
let reviewerB: Actor;
let editor: Actor;
let soloWorkspaceId = "";
let soloFolderId = "";
let solo: Actor;

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

async function makeUser(suffix: string) {
  return prisma.user.create({
    data: { username: `${stamp}-${suffix}`, passwordHash: "test-hash" },
  });
}

async function makeSession(userId: string) {
  const token = randomSessionToken();
  await prisma.session.create({
    data: {
      token,
      userId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return token;
}

async function claimedInReview(opts: {
  workspaceId: string;
  folderId: string;
  creator: Actor;
  claimer: Actor;
  name: string;
}) {
  sessionToken = opts.creator.token;
  const created = await createTaskAction(
    null,
    form({
      workspaceId: opts.workspaceId,
      folderId: opts.folderId,
      name: opts.name,
    }),
  );
  assert.equal(created.ok, true, created.ok ? "" : created.error);
  const task = await prisma.task.findFirstOrThrow({
    where: { workspaceId: opts.workspaceId, name: opts.name },
  });
  sessionToken = opts.claimer.token;
  const claimed = await claimTaskAction(
    null,
    form({ workspaceId: opts.workspaceId, taskId: task.id }),
  );
  assert.equal(claimed.ok, true, claimed.ok ? "" : claimed.error);
  const submitted = await completeTaskAction(
    null,
    form({
      workspaceId: opts.workspaceId,
      taskId: task.id,
      comment: "done",
    }),
  );
  assert.equal(submitted.ok, true, submitted.ok ? "" : submitted.error);
  return task.id;
}

describe(
  "self-approval and mustSendApproval",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      ({
        claimTaskAction,
        completeTaskAction,
        completeOwnTaskAction,
        reviewTaskAction,
        createTaskAction,
        moveTaskToFolderAction,
      } = await import("../app/actions/tasks"));

      const ownerUser = await makeUser("owner");
      owner = { userId: ownerUser.id, token: await makeSession(ownerUser.id) };
      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-ws`, ownerId: ownerUser.id },
      });
      workspaceId = workspace.id;
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: ownerUser.id,
          role: "OWNER",
          mustSendApproval: false,
        },
      });
      folderId = (
        await prisma.folder.create({
          data: { workspaceId, name: `${stamp}-folder` },
        })
      ).id;

      const reviewerAUser = await makeUser("reviewer-a");
      reviewerA = {
        userId: reviewerAUser.id,
        token: await makeSession(reviewerAUser.id),
      };
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: reviewerAUser.id,
          role: "ADMIN",
          mustSendApproval: true,
        },
      });

      const reviewerBUser = await makeUser("reviewer-b");
      reviewerB = {
        userId: reviewerBUser.id,
        token: await makeSession(reviewerBUser.id),
      };
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: reviewerBUser.id,
          role: "ADMIN",
          mustSendApproval: false,
        },
      });

      const editorUser = await makeUser("editor");
      editor = {
        userId: editorUser.id,
        token: await makeSession(editorUser.id),
      };
      await prisma.membership.create({
        data: {
          workspaceId,
          userId: editorUser.id,
          role: "EDITOR",
          mustSendApproval: true,
        },
      });

      const soloUser = await makeUser("solo");
      solo = { userId: soloUser.id, token: await makeSession(soloUser.id) };
      const soloWorkspace = await prisma.workspace.create({
        data: { name: `${stamp}-solo`, ownerId: soloUser.id },
      });
      soloWorkspaceId = soloWorkspace.id;
      await prisma.membership.create({
        data: {
          workspaceId: soloWorkspaceId,
          userId: soloUser.id,
          role: "OWNER",
          mustSendApproval: true,
        },
      });
      soloFolderId = (
        await prisma.folder.create({
          data: { workspaceId: soloWorkspaceId, name: `${stamp}-solo-folder` },
        })
      ).id;
    });

    after(async () => {
      sessionToken = "";
      for (const id of [workspaceId, soloWorkspaceId]) {
        if (!id) continue;
        await prisma.workspace.delete({ where: { id } }).catch(() => null);
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("1. reviewer with mustSendApproval cannot self-approve; another reviewer can", async () => {
      const taskId = await claimedInReview({
        workspaceId,
        folderId,
        creator: owner,
        claimer: reviewerA,
        name: `${stamp}-self`,
      });

      sessionToken = reviewerA.token;
      const selfApprove = await reviewTaskAction(
        null,
        form({ workspaceId, taskId, decision: "approve" }),
      );
      assert.equal(selfApprove.ok, false);
      if (!selfApprove.ok) {
        assert.match(selfApprove.error, /approve your own task/i);
      }
      const selfSendBack = await reviewTaskAction(
        null,
        form({
          workspaceId,
          taskId,
          decision: "reopen",
          reason: "mine",
        }),
      );
      assert.equal(selfSendBack.ok, false);
      if (!selfSendBack.ok) {
        assert.match(selfSendBack.error, /send back your own task/i);
      }
      const stillReview = await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
      });
      assert.equal(stillReview.status, "IN_REVIEW");

      sessionToken = reviewerB.token;
      const otherApprove = await reviewTaskAction(
        null,
        form({ workspaceId, taskId, decision: "approve" }),
      );
      assert.equal(otherApprove.ok, true, otherApprove.ok ? "" : otherApprove.error);
      const done = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      assert.equal(done.status, "DONE");
    });

    it("2. admin with mustSendApproval false completes their own task", async () => {
      sessionToken = owner.token;
      const created = await createTaskAction(
        null,
        form({
          workspaceId,
          folderId,
          name: `${stamp}-admin-own`,
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const task = await prisma.task.findFirstOrThrow({
        where: { workspaceId, name: `${stamp}-admin-own` },
      });
      sessionToken = reviewerB.token;
      const claimed = await claimTaskAction(
        null,
        form({ workspaceId, taskId: task.id }),
      );
      assert.equal(claimed.ok, true, claimed.ok ? "" : claimed.error);
      const completed = await completeOwnTaskAction(
        null,
        form({ workspaceId, taskId: task.id }),
      );
      assert.equal(completed.ok, true, completed.ok ? "" : completed.error);
      const done = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(done.status, "DONE");
    });

    it("3. editor without canReview cannot approve", async () => {
      const taskId = await claimedInReview({
        workspaceId,
        folderId,
        creator: owner,
        claimer: editor,
        name: `${stamp}-editor`,
      });
      sessionToken = editor.token;
      const approve = await reviewTaskAction(
        null,
        form({ workspaceId, taskId, decision: "approve" }),
      );
      assert.equal(approve.ok, false);
      const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      assert.equal(task.status, "IN_REVIEW");
    });

    it("4. solo workspace claimer completes their own task", async () => {
      sessionToken = solo.token;
      const created = await createTaskAction(
        null,
        form({
          workspaceId: soloWorkspaceId,
          folderId: soloFolderId,
          name: `${stamp}-solo-task`,
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const task = await prisma.task.findFirstOrThrow({
        where: { workspaceId: soloWorkspaceId, name: `${stamp}-solo-task` },
      });
      const claimed = await claimTaskAction(
        null,
        form({ workspaceId: soloWorkspaceId, taskId: task.id }),
      );
      assert.equal(claimed.ok, true, claimed.ok ? "" : claimed.error);
      const completed = await completeOwnTaskAction(
        null,
        form({ workspaceId: soloWorkspaceId, taskId: task.id }),
      );
      assert.equal(completed.ok, true, completed.ok ? "" : completed.error);
      const done = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(done.status, "DONE");
    });

    it("5. self-approval stays rejected after a folder move", async () => {
      const dest = await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-dest` },
      });
      const taskId = await claimedInReview({
        workspaceId,
        folderId,
        creator: owner,
        claimer: reviewerA,
        name: `${stamp}-moved-self`,
      });
      sessionToken = reviewerA.token;
      const moved = await moveTaskToFolderAction(
        null,
        form({ workspaceId, taskId, folderId: dest.id }),
      );
      assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
      const approve = await reviewTaskAction(
        null,
        form({ workspaceId, taskId, decision: "approve" }),
      );
      assert.equal(approve.ok, false);
      const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      assert.equal(task.status, "IN_REVIEW");
      assert.equal(task.folderId, dest.id);
    });
  },
);
