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

type CreateTaskAction = typeof import("../app/actions/tasks").createTaskAction;
type UpdateTaskAction = typeof import("../app/actions/tasks").updateTaskAction;
type DeleteTaskAction = typeof import("../app/actions/tasks").deleteTaskAction;
type ReviewTaskAction = typeof import("../app/actions/tasks").reviewTaskAction;
type LoadTaskDetailAction =
  typeof import("../app/actions/task-detail").loadTaskDetailAction;
type ClaimTaskAction = typeof import("../app/actions/tasks").claimTaskAction;
type AddPrivateTagAction =
  typeof import("../app/actions/tasks").addPrivateTagAction;
type ForceUnclaimTaskAction =
  typeof import("../app/actions/tasks").forceUnclaimTaskAction;
type ReopenCompletedTaskAction =
  typeof import("../app/actions/tasks").reopenCompletedTaskAction;
type PostTaskCommentAction =
  typeof import("../app/actions/task-comments").postTaskCommentAction;
type EditTaskCommentAction =
  typeof import("../app/actions/task-comments").editTaskCommentAction;

let createTaskAction: CreateTaskAction;
let updateTaskAction: UpdateTaskAction;
let deleteTaskAction: DeleteTaskAction;
let reviewTaskAction: ReviewTaskAction;
let loadTaskDetailAction: LoadTaskDetailAction;
let claimTaskAction: ClaimTaskAction;
let addPrivateTagAction: AddPrivateTagAction;
let forceUnclaimTaskAction: ForceUnclaimTaskAction;
let reopenCompletedTaskAction: ReopenCompletedTaskAction;
let postTaskCommentAction: PostTaskCommentAction;
let editTaskCommentAction: EditTaskCommentAction;
let moveTaskToFolderAction: typeof import("../app/actions/tasks").moveTaskToFolderAction;
let removeTaskTagAction: typeof import("../app/actions/tasks").removeTaskTagAction;
let addPublicTagAction: typeof import("../app/actions/tasks").addPublicTagAction;
let assignTaskAction: typeof import("../app/actions/tasks").assignTaskAction;
let completeOwnTaskAction: typeof import("../app/actions/tasks").completeOwnTaskAction;
let completeTaskAction: typeof import("../app/actions/tasks").completeTaskAction;
let unclaimTaskAction: typeof import("../app/actions/tasks").unclaimTaskAction;
let undoCompleteTaskAction: typeof import("../app/actions/tasks").undoCompleteTaskAction;
let toggleChecklistItemAction: typeof import("../app/actions/tasks").toggleChecklistItemAction;
let deleteTaskCommentAction: typeof import("../app/actions/task-comments").deleteTaskCommentAction;
let renameFolderAction: typeof import("../app/actions/tasks").renameFolderAction;
let moveFolderAction: typeof import("../app/actions/tasks").moveFolderAction;
let deleteFolderAction: typeof import("../app/actions/tasks").deleteFolderAction;

const stamp = `r4p1-${Date.now()}`;

type Actor = {
  userId: string;
  membershipId: string;
  token: string;
  role: "OWNER" | "ADMIN" | "EDITOR" | "MEMBER";
};

let workspaceId = "";
let openFolderId = "";
let hiddenFolderId = "";
let viewOnlyFolderId = "";
let alwaysAccessFolderId = "";
let adminFolderId = "";
let owner: Actor;
let workspaceAdmin: Actor;
let editorClaim: Actor;
let memberClaim: Actor;
let viewOnlyMember: Actor;
let alwaysAccessMember: Actor;
let hiddenMember: Actor;
let folderAdminEditor: Actor;
let createdByMemberTaskId = "";
let createdByEditorTaskId = "";
let reviewTaskId = "";
let hiddenTaskId = "";
let adminFolderTaskId = "";
let alwaysAccessTaskId = "";

function asActor(actor: Actor) {
  sessionToken = actor.token;
}

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

function isNotFound(result: { ok: boolean; error?: string } | null) {
  return Boolean(
    result &&
      !result.ok &&
      /not found/i.test(result.error ?? ""),
  );
}

async function makeUser(suffix: string) {
  return prisma.user.create({
    data: {
      username: `${stamp}-${suffix}`,
      passwordHash: "test-hash",
    },
  });
}

async function makeMember(
  userId: string,
  role: Actor["role"],
  customRoleId?: string,
): Promise<Actor> {
  const membership = await prisma.membership.create({
    data: { workspaceId, userId, role },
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
      userId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { userId, membershipId: membership.id, token, role };
}

describe("task create/edit permission matrix", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  before(async () => {
    ({
      createTaskAction,
      updateTaskAction,
      deleteTaskAction,
      reviewTaskAction,
      claimTaskAction,
      addPrivateTagAction,
      forceUnclaimTaskAction,
      reopenCompletedTaskAction,
      moveTaskToFolderAction,
      removeTaskTagAction,
      addPublicTagAction,
      assignTaskAction,
      completeOwnTaskAction,
      completeTaskAction,
      unclaimTaskAction,
      undoCompleteTaskAction,
      toggleChecklistItemAction,
      renameFolderAction,
      moveFolderAction,
      deleteFolderAction,
    } = await import("../app/actions/tasks"));
    ({ loadTaskDetailAction } = await import("../app/actions/task-detail"));
    ({
      postTaskCommentAction,
      editTaskCommentAction,
      deleteTaskCommentAction,
    } = await import("../app/actions/task-comments"));
    const ownerUser = await makeUser("owner");
    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId: ownerUser.id },
    });
    workspaceId = workspace.id;

    const claimRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-claim` },
    });
    const viewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-view` },
    });
    const adminRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-admin` },
    });
    const hiddenRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-hidden` },
    });

    owner = await makeMember(ownerUser.id, "OWNER");
    workspaceAdmin = await makeMember((await makeUser("admin")).id, "ADMIN");
    editorClaim = await makeMember(
      (await makeUser("editor")).id,
      "EDITOR",
      claimRole.id,
    );
    memberClaim = await makeMember(
      (await makeUser("member")).id,
      "MEMBER",
      claimRole.id,
    );
    viewOnlyMember = await makeMember(
      (await makeUser("view")).id,
      "MEMBER",
      viewRole.id,
    );
    alwaysAccessMember = await makeMember(
      (await makeUser("always-view")).id,
      "MEMBER",
    );
    hiddenMember = await makeMember(
      (await makeUser("hidden")).id,
      "MEMBER",
      hiddenRole.id,
    );
    folderAdminEditor = await makeMember(
      (await makeUser("folder-admin")).id,
      "EDITOR",
      adminRole.id,
    );

    openFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-open` },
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

    viewOnlyFolderId = (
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

    alwaysAccessFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-always-view`,
          hideFromUnauthorized: true,
          alwaysAccessible: true,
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

    adminFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-admin-folder`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: [
              {
                roleId: adminRole.id,
                canView: true,
                canClaim: true,
                canReview: false,
                canAdmin: true,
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

    createdByMemberTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: viewOnlyFolderId,
          name: "member task",
          createdById: viewOnlyMember.userId,
        },
      })
    ).id;
    createdByEditorTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: openFolderId,
          name: "editor task",
          createdById: editorClaim.userId,
        },
      })
    ).id;
    reviewTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: adminFolderId,
          name: "review task",
          createdById: memberClaim.userId,
          status: "IN_REVIEW",
          assigneeId: memberClaim.userId,
        },
      })
    ).id;
    hiddenTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: hiddenFolderId,
          name: "hidden task",
          createdById: memberClaim.userId,
        },
      })
    ).id;
    adminFolderTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: adminFolderId,
          name: "admin folder task",
          createdById: memberClaim.userId,
        },
      })
    ).id;
    alwaysAccessTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          folderId: alwaysAccessFolderId,
          name: "always view task",
          createdById: memberClaim.userId,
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

  it("1. member with claim in open folder creates a task", async () => {
    asActor(memberClaim);
    const name = `${stamp}-member-create`;
    const result = await createTaskAction(
      null,
      form({ workspaceId, folderId: openFolderId, name }),
    );
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const created = await prisma.task.findFirst({
      where: { workspaceId, folderId: openFolderId, name, deletedAt: null },
    });
    assert.ok(created);
  });

  it("2. editor with claim in open folder creates and edits a task", async () => {
    asActor(editorClaim);
    const name = `${stamp}-editor-create`;
    const created = await createTaskAction(
      null,
      form({ workspaceId, folderId: openFolderId, name }),
    );
    assert.equal(created.ok, true, created.ok ? "" : created.error);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: createdByEditorTaskId,
        name: "editor edited",
        description: "updated",
        priority: "HIGH",
      }),
    );
    assert.equal(edited.ok, true, edited.ok ? "" : edited.error);
    const task = await prisma.task.findUnique({
      where: { id: createdByEditorTaskId },
    });
    assert.equal(task?.name, "editor edited");
  });

  it("3. view-only member create is rejected", async () => {
    asActor(viewOnlyMember);
    const result = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: viewOnlyFolderId,
        name: `${stamp}-view-create`,
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(isNotFound(result), false);
  });

  it("4. view-only non-creator edit is rejected", async () => {
    asActor(viewOnlyMember);
    const other = await prisma.task.create({
      data: {
        workspaceId,
        folderId: viewOnlyFolderId,
        name: "someone else",
        createdById: memberClaim.userId,
      },
    });
    const result = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: other.id,
        name: "hijack",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(isNotFound(result), false);
    const task = await prisma.task.findUnique({ where: { id: other.id } });
    assert.equal(task?.name, "someone else");
  });

  it("5. creator who is now view-only edits own task", async () => {
    asActor(viewOnlyMember);
    const result = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: createdByMemberTaskId,
        name: "creator edited",
        description: "",
        priority: "LOW",
      }),
    );
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const task = await prisma.task.findUnique({
      where: { id: createdByMemberTaskId },
    });
    assert.equal(task?.name, "creator edited");
  });

  it("6. claim-only non-creator delete is rejected", async () => {
    asActor(memberClaim);
    const result = await deleteTaskAction(
      null,
      form({ workspaceId, taskId: createdByEditorTaskId }),
    );
    assert.equal(result.ok, false);
    const task = await prisma.task.findUnique({
      where: { id: createdByEditorTaskId },
    });
    assert.equal(task?.deletedAt, null);
  });

  it("7. creator, folder-admin, and workspace admin can delete", async () => {
    const own = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: "creator delete",
        createdById: memberClaim.userId,
      },
    });
    asActor(memberClaim);
    const creatorDelete = await deleteTaskAction(
      null,
      form({ workspaceId, taskId: own.id }),
    );
    assert.equal(creatorDelete.ok, true, creatorDelete.ok ? "" : creatorDelete.error);

    asActor(folderAdminEditor);
    const adminDelete = await deleteTaskAction(
      null,
      form({ workspaceId, taskId: adminFolderTaskId }),
    );
    assert.equal(adminDelete.ok, true, adminDelete.ok ? "" : adminDelete.error);

    const anyTask = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: "workspace admin delete",
        createdById: memberClaim.userId,
      },
    });
    asActor(workspaceAdmin);
    const workspaceDelete = await deleteTaskAction(
      null,
      form({ workspaceId, taskId: anyTask.id }),
    );
    assert.equal(
      workspaceDelete.ok,
      true,
      workspaceDelete.ok ? "" : workspaceDelete.error,
    );
    asActor(owner);
  });

  it("8. editor with claim but no canReview cannot approve or send back", async () => {
    asActor(editorClaim);
    const approve = await reviewTaskAction(
      null,
      form({
        workspaceId,
        taskId: reviewTaskId,
        decision: "approve",
      }),
    );
    assert.equal(approve.ok, false);
    const sendBack = await reviewTaskAction(
      null,
      form({
        workspaceId,
        taskId: reviewTaskId,
        decision: "reopen",
        reason: "needs work",
      }),
    );
    assert.equal(sendBack.ok, false);
    const task = await prisma.task.findUnique({ where: { id: reviewTaskId } });
    assert.equal(task?.status, "IN_REVIEW");

    asActor(folderAdminEditor);
    const folderAdminReview = await reviewTaskAction(
      null,
      form({
        workspaceId,
        taskId: reviewTaskId,
        decision: "approve",
      }),
    );
    assert.equal(folderAdminReview.ok, false);
  });

  it("9. member with no folder view gets not-found for create, edit, delete, and detail", async () => {
    asActor(hiddenMember);
    const created = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: hiddenFolderId,
        name: `${stamp}-hidden-create`,
      }),
    );
    assert.equal(created.ok, false);
    assert.equal(isNotFound(created), true);

    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: hiddenTaskId,
        name: "nope",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    assert.equal(isNotFound(edited), true);

    const deleted = await deleteTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    assert.equal(deleted.ok, false);
    assert.equal(isNotFound(deleted), true);

    const detail = await loadTaskDetailAction(hiddenTaskId);
    assert.equal(detail.ok, false);
    assert.equal(isNotFound(detail), true);
  });

  it("10. alwaysAccessible non-holder is view-only; claim grant holder can create/edit/claim", async () => {
    asActor(alwaysAccessMember);
    const detail = await loadTaskDetailAction(alwaysAccessTaskId);
    assert.equal(detail.ok, true, detail.ok ? "" : detail.error);

    const created = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: alwaysAccessFolderId,
        name: `${stamp}-always-create`,
      }),
    );
    assert.equal(created.ok, false);

    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: alwaysAccessTaskId,
        name: "always hijack",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const task = await prisma.task.findUnique({
      where: { id: alwaysAccessTaskId },
    });
    assert.equal(task?.name, "always view task");

    const claimed = await claimTaskAction(
      null,
      form({ workspaceId, taskId: alwaysAccessTaskId }),
    );
    assert.equal(claimed.ok, false);
    const afterClaim = await prisma.task.findUnique({
      where: { id: alwaysAccessTaskId },
    });
    assert.equal(afterClaim?.assigneeId, null);

    asActor(memberClaim);
    const grantedCreate = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: alwaysAccessFolderId,
        name: `${stamp}-always-granted-create`,
      }),
    );
    assert.equal(grantedCreate.ok, true, grantedCreate.ok ? "" : grantedCreate.error);
    const grantTask = await prisma.task.create({
      data: {
        workspaceId,
        folderId: alwaysAccessFolderId,
        name: `${stamp}-always-grant-task`,
        createdById: owner.userId,
      },
    });
    const grantedEdit = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: grantTask.id,
        name: `${stamp}-always-grant-edited`,
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(grantedEdit.ok, true, grantedEdit.ok ? "" : grantedEdit.error);
    const grantedClaim = await claimTaskAction(
      null,
      form({ workspaceId, taskId: grantTask.id }),
    );
    assert.equal(grantedClaim.ok, true, grantedClaim.ok ? "" : grantedClaim.error);
  });

  it("11. private tag on a hidden or missing task returns the same not-found", async () => {
    asActor(hiddenMember);
    const hidden = await addPrivateTagAction(
      null,
      form({
        workspaceId,
        taskId: hiddenTaskId,
        name: "secret-tag",
      }),
    );
    const missing = await addPrivateTagAction(
      null,
      form({
        workspaceId,
        taskId: "missing-task-id",
        name: "secret-tag",
      }),
    );
    assert.equal(hidden.ok, false);
    assert.equal(missing.ok, false);
    if (!hidden.ok && !missing.ok) {
      assert.equal(hidden.error, "Task not found.");
      assert.equal(missing.error, hidden.error);
    }
  });

  it("12. alwaysAccessible non-holder comment post/edit is rejected and view still works", async () => {
    asActor(alwaysAccessMember);
    const detail = await loadTaskDetailAction(alwaysAccessTaskId);
    assert.equal(detail.ok, true, detail.ok ? "" : "error" in detail ? detail.error : "");
    if (detail.ok) assert.equal(detail.canDiscuss, false);

    const posted = await postTaskCommentAction(
      null,
      form({ taskId: alwaysAccessTaskId, body: "view only comment" }),
    );
    assert.equal(posted.ok, false);

    const seeded = await prisma.taskComment.create({
      data: {
        taskId: alwaysAccessTaskId,
        authorId: alwaysAccessMember.userId,
        body: "seeded view-only comment",
      },
    });
    const edited = await editTaskCommentAction(
      null,
      form({ commentId: seeded.id, body: "edited view-only comment" }),
    );
    assert.equal(edited.ok, false);
    const still = await prisma.taskComment.findUniqueOrThrow({
      where: { id: seeded.id },
    });
    assert.equal(still.body, "seeded view-only comment");
  });

  it("13. peer force-unclaim is rejected; claimer, reviewer, and admin succeed", async () => {
    const reviewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-review` },
    });
    const claimRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-claim` },
    });
    const peerFolder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-peer`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: claimRole.id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
            {
              roleId: reviewRole.id,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: false,
            },
          ],
        },
      },
    });
    const reviewer = await makeMember(
      (await makeUser("reviewer")).id,
      "MEMBER",
      reviewRole.id,
    );

    const claimed = await prisma.task.create({
      data: {
        workspaceId,
        folderId: peerFolder.id,
        name: `${stamp}-claimed-peer`,
        createdById: owner.userId,
        assigneeId: memberClaim.userId,
        status: "CLAIMED",
      },
    });
    asActor(editorClaim);
    const peer = await forceUnclaimTaskAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        reason: "peer unclaim",
      }),
    );
    assert.equal(peer.ok, false);

    asActor(memberClaim);
    const self = await forceUnclaimTaskAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        reason: "claimer unclaim",
      }),
    );
    assert.equal(self.ok, true, self.ok ? "" : self.error);

    await prisma.task.update({
      where: { id: claimed.id },
      data: { assigneeId: memberClaim.userId, status: "CLAIMED" },
    });
    asActor(reviewer);
    const reviewed = await forceUnclaimTaskAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        reason: "reviewer unclaim",
      }),
    );
    assert.equal(reviewed.ok, true, reviewed.ok ? "" : reviewed.error);

    await prisma.task.update({
      where: { id: claimed.id },
      data: { assigneeId: memberClaim.userId, status: "CLAIMED" },
    });
    asActor(workspaceAdmin);
    const admin = await forceUnclaimTaskAction(
      null,
      form({
        workspaceId,
        taskId: claimed.id,
        reason: "admin unclaim",
      }),
    );
    assert.equal(admin.ok, true, admin.ok ? "" : admin.error);
  });

  it("14. peer reopen of a DONE task is rejected", async () => {
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-done-peer`,
        createdById: owner.userId,
        assigneeId: memberClaim.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(editorClaim);
    const peer = await reopenCompletedTaskAction(
      null,
      form({ workspaceId, taskId: done.id }),
    );
    assert.equal(peer.ok, false);
    const still = await prisma.task.findUniqueOrThrow({ where: { id: done.id } });
    assert.equal(still.status, "DONE");
  });

  it("15. self-approval stays rejected after force-unclaim", async () => {
    const reviewRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-review` },
    });
    const reviewer = await makeMember(
      (await makeUser("self-reviewer")).id,
      "MEMBER",
      reviewRole.id,
    );
    await prisma.membership.update({
      where: { id: reviewer.membershipId },
      data: { mustSendApproval: true },
    });
    const peerFolder = await prisma.folder.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-peer` },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: peerFolder.id,
        name: `${stamp}-self-approve`,
        createdById: reviewer.userId,
        assigneeId: reviewer.userId,
        status: "IN_REVIEW",
      },
    });
    asActor(reviewer);
    const unclaimed = await forceUnclaimTaskAction(
      null,
      form({
        workspaceId,
        taskId: task.id,
        reason: "reclaim later",
      }),
    );
    assert.equal(unclaimed.ok, true, unclaimed.ok ? "" : unclaimed.error);
    await prisma.task.update({
      where: { id: task.id },
      data: {
        assigneeId: reviewer.userId,
        status: "IN_REVIEW",
      },
    });
    const approved = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: task.id, decision: "approve" }),
    );
    assert.equal(approved.ok, false);
  });

  it("r9. locked move, tag, update, assignee, and undo gates", async () => {
    const reviewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-dest-review` },
    });
    const sourceFolder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-move-source`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: (await prisma.workspaceRole.findFirstOrThrow({
              where: { workspaceId, name: `${stamp}-claim` },
            })).id,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const destFolder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-move-dest`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: (await prisma.workspaceRole.findFirstOrThrow({
                where: { workspaceId, name: `${stamp}-claim` },
              })).id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
            {
              roleId: reviewRole.id,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: false,
            },
          ],
        },
      },
    });
    const peer = await makeMember(
      (await makeUser("move-peer")).id,
      "EDITOR",
      (await prisma.workspaceRole.findFirstOrThrow({
        where: { workspaceId, name: `${stamp}-claim` },
      })).id,
    );
    await prisma.membershipRole.create({
      data: { membershipId: peer.membershipId, roleId: reviewRole.id },
    });
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: sourceFolder.id,
        name: `${stamp}-move-done`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(peer);
    const moved = await moveTaskToFolderAction(
      null,
      form({ workspaceId, taskId: done.id, folderId: destFolder.id }),
    );
    assert.equal(moved.ok, false);
    asActor(owner);
    const ownerMove = await moveTaskToFolderAction(
      null,
      form({ workspaceId, taskId: done.id, folderId: destFolder.id }),
    );
    assert.equal(ownerMove.ok, true, ownerMove.ok ? "" : ownerMove.error);

    const hiddenTask = await prisma.task.findUniqueOrThrow({
      where: { id: hiddenTaskId },
    });
    const tag = await prisma.tag.create({
      data: {
        workspaceId,
        name: `${stamp}-public`,
        isPublic: true,
        creatorId: owner.userId,
      },
    });
    await prisma.taskTag.create({ data: { taskId: hiddenTask.id, tagId: tag.id } });
    asActor(editorClaim);
    const noView = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: hiddenTask.id, tagId: tag.id }),
    );
    // editorClaim has claim role on hidden folder, so use view-only member
    asActor(viewOnlyMember);
    const viewOnlyRemove = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: hiddenTask.id, tagId: tag.id }),
    );
    assert.equal(viewOnlyRemove.ok, false);
    const viewOnlyAdd = await addPublicTagAction(
      null,
      form({
        workspaceId,
        taskId: alwaysAccessTaskId,
        name: `${stamp}-view-only-tag`,
      }),
    );
    asActor(alwaysAccessMember);
    const alwaysViewTag = await addPublicTagAction(
      null,
      form({
        workspaceId,
        taskId: alwaysAccessTaskId,
        name: `${stamp}-always-view-tag`,
      }),
    );
    assert.equal(alwaysViewTag.ok, false);
    assert.equal(viewOnlyAdd.ok, false);
    asActor(hiddenMember);
    const hiddenRemove = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: hiddenTask.id, tagId: tag.id }),
    );
    assert.equal(hiddenRemove.ok, false);
    void noView;

    const doneEdit = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-done-edit`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(editorClaim);
    const peerEdit = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: doneEdit.id,
        name: "changed",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(peerEdit.ok, false);
    asActor(owner);
    const ownerEdit = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: doneEdit.id,
        name: "owner-changed",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(ownerEdit.ok, true, ownerEdit.ok ? "" : ownerEdit.error);

    const alwaysTask = await prisma.task.create({
      data: {
        workspaceId,
        folderId: alwaysAccessFolderId,
        name: `${stamp}-always-assignee`,
        createdById: owner.userId,
        assigneeId: alwaysAccessMember.userId,
        status: "CLAIMED",
      },
    });
    asActor(owner);
    const assignDenied = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: (
          await prisma.task.create({
            data: {
              workspaceId,
              folderId: hiddenFolderId,
              name: `${stamp}-assign-open`,
              createdById: owner.userId,
              status: "OPEN",
            },
          })
        ).id,
        assignTo: alwaysAccessMember.userId,
      }),
    );
    assert.equal(assignDenied.ok, false);
    const alwaysAssignTask = await prisma.task.create({
      data: {
        workspaceId,
        folderId: alwaysAccessFolderId,
        name: `${stamp}-always-assign`,
        createdById: owner.userId,
        status: "OPEN",
      },
    });
    const assignGranted = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: alwaysAssignTask.id,
        assignTo: memberClaim.userId,
      }),
    );
    assert.equal(assignGranted.ok, true, assignGranted.ok ? "" : assignGranted.error);
    asActor(alwaysAccessMember);
    const submitDenied = await completeTaskAction(
      null,
      form({ workspaceId, taskId: alwaysTask.id, comment: "done" }),
    );
    assert.equal(submitDenied.ok, false);
    const completeDenied = await completeOwnTaskAction(
      null,
      form({ workspaceId, taskId: alwaysTask.id }),
    );
    assert.equal(completeDenied.ok, false);
    const privateDenied = await addPrivateTagAction(
      null,
      form({ workspaceId, taskId: alwaysTask.id, name: "mine" }),
    );
    assert.equal(privateDenied.ok, false);
    const unclaimDenied = await unclaimTaskAction(
      null,
      form({ workspaceId, taskId: alwaysTask.id, reason: "nope" }),
    );
    assert.equal(unclaimDenied.ok, false);

    const reviewChild = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: viewOnlyFolderId,
        name: `${stamp}-review-child`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: (await prisma.workspaceRole.findFirstOrThrow({
              where: { workspaceId, name: `${stamp}-view` },
            })).id,
            canView: true,
            canClaim: false,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const completed = await prisma.task.create({
      data: {
        workspaceId,
        folderId: reviewChild.id,
        name: `${stamp}-undo-child`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
        completedById: owner.userId,
        completedFromStatus: "CLAIMED",
      },
    });
    asActor(viewOnlyMember);
    const undoDenied = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: completed.id }),
    );
    assert.equal(undoDenied.ok, false);

    const lockedItem = await prisma.taskChecklistItem.create({
      data: { taskId: doneEdit.id, label: "locked", done: false },
    });
    asActor(editorClaim);
    const checklistDenied = await toggleChecklistItemAction(
      null,
      form({ workspaceId, taskId: doneEdit.id, itemId: lockedItem.id }),
    );
    assert.equal(checklistDenied.ok, false);
    const tagDenied = await addPublicTagAction(
      null,
      form({ workspaceId, taskId: doneEdit.id, name: `${stamp}-locked-tag` }),
    );
    assert.equal(tagDenied.ok, false);
  });

  it("alwaysAccessible review grant approves and undo-completes", async () => {
    const reviewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-always-review` },
    });
    const reviewer = await makeMember(
      (await makeUser("always-reviewer")).id,
      "MEMBER",
      reviewRole.id,
    );
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-review-folder`,
        hideFromUnauthorized: true,
        alwaysAccessible: true,
        requiredRoles: {
          create: {
            roleId: reviewRole.id,
            canView: true,
            canClaim: false,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const reviewTask = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-review-task`,
        createdById: owner.userId,
        assigneeId: alwaysAccessMember.userId,
        status: "IN_REVIEW",
      },
    });
    asActor(reviewer);
    const approved = await reviewTaskAction(
      null,
      form({
        workspaceId,
        taskId: reviewTask.id,
        decision: "approve",
      }),
    );
    assert.equal(approved.ok, true, approved.ok ? "" : approved.error);
    const done = await prisma.task.findUniqueOrThrow({
      where: { id: reviewTask.id },
    });
    assert.equal(done.status, "DONE");

    const completed = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-undo-task`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
        completedById: owner.userId,
        completedFromStatus: "CLAIMED",
      },
    });
    const undone = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: completed.id }),
    );
    assert.equal(undone.ok, true, undone.ok ? "" : undone.error);
  });

  it("completed-delete counts and actions stay inside authorized folders", async () => {
    const { countCompletedInScope, deleteCompletedTasks } = await import(
      "./completed-delete"
    );
    await prisma.task.create({
      data: {
        workspaceId,
        folderId: hiddenFolderId,
        name: `${stamp}-hidden-done`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-open-done`,
        createdById: editorClaim.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    const editorCount = await countCompletedInScope(workspaceId, null, {
      userId: editorClaim.userId,
      membershipId: editorClaim.membershipId,
      role: editorClaim.role,
    });
    const ownerCount = await countCompletedInScope(workspaceId, null, {
      userId: owner.userId,
      membershipId: owner.membershipId,
      role: owner.role,
    });
    const editorHiddenCount = await countCompletedInScope(
      workspaceId,
      hiddenFolderId,
      {
        userId: editorClaim.userId,
        membershipId: editorClaim.membershipId,
        role: editorClaim.role,
      },
    );
    const editorOpenCount = await countCompletedInScope(
      workspaceId,
      openFolderId,
      {
        userId: editorClaim.userId,
        membershipId: editorClaim.membershipId,
        role: editorClaim.role,
      },
    );
    assert.equal(editorHiddenCount, 0);
    assert.equal(editorOpenCount, 1);
    assert.equal(editorCount, editorOpenCount);
    assert.equal(ownerCount >= editorCount + 1, true);
    const editorDelete = await deleteCompletedTasks({
      workspaceId,
      actorId: editorClaim.userId,
      membershipId: editorClaim.membershipId,
      role: editorClaim.role,
    });
    assert.equal(editorDelete.ok, true, editorDelete.ok ? "" : editorDelete.error);
    const hiddenStill = await prisma.task.findFirst({
      where: { workspaceId, name: `${stamp}-hidden-done`, deletedAt: null },
    });
    assert.ok(hiddenStill);
    const ownerDelete = await deleteCompletedTasks({
      workspaceId,
      actorId: owner.userId,
      membershipId: owner.membershipId,
      role: owner.role,
    });
    assert.equal(ownerDelete.ok, true, ownerDelete.ok ? "" : ownerDelete.error);

    const adminRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-admin` },
    });
    const viewRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-view` },
    });
    const memberAdmin = await makeMember(
      (await makeUser("member-admin-del")).id,
      "MEMBER",
      adminRole.id,
    );
    const editorView = await makeMember(
      (await makeUser("editor-view-del")).id,
      "EDITOR",
      viewRole.id,
    );
    const scoped = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-delete-scope`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: adminRole.id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: true,
            },
            {
              roleId: viewRole.id,
              canView: true,
              canClaim: false,
              canReview: false,
              canAdmin: false,
            },
          ],
        },
      },
    });
    await prisma.task.create({
      data: {
        workspaceId,
        folderId: scoped.id,
        name: `${stamp}-scoped-done`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    const memberAdminCount = await countCompletedInScope(workspaceId, scoped.id, {
      userId: memberAdmin.userId,
      membershipId: memberAdmin.membershipId,
      role: memberAdmin.role,
    });
    const editorViewCount = await countCompletedInScope(workspaceId, scoped.id, {
      userId: editorView.userId,
      membershipId: editorView.membershipId,
      role: editorView.role,
    });
    assert.equal(memberAdminCount, 1);
    assert.equal(editorViewCount, 0);
    const memberAdminDelete = await deleteCompletedTasks({
      workspaceId,
      folderId: scoped.id,
      actorId: memberAdmin.userId,
      membershipId: memberAdmin.membershipId,
      role: memberAdmin.role,
    });
    assert.equal(
      memberAdminDelete.ok,
      true,
      memberAdminDelete.ok ? "" : memberAdminDelete.error,
    );
    const scopedGone = await prisma.task.findFirst({
      where: { workspaceId, name: `${stamp}-scoped-done`, deletedAt: null },
    });
    assert.equal(scopedGone, null);
  });

  it("alwaysAccessible hide-off with no grants rejects non-holders and lets grant holders act", async () => {
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-open-nogrant`,
        hideFromUnauthorized: false,
        alwaysAccessible: true,
      },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-open-task`,
        createdById: owner.userId,
      },
    });
    asActor(alwaysAccessMember);
    const created = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-open-create`,
      }),
    );
    assert.equal(created.ok, false);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: task.id,
        name: "no-grant-edit",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const claimed = await claimTaskAction(
      null,
      form({ workspaceId, taskId: task.id }),
    );
    assert.equal(claimed.ok, false);
    const posted = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body: "no grant comment" }),
    );
    assert.equal(posted.ok, false);

    const claimRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-claim` },
    });
    await prisma.folderRole.create({
      data: {
        folderId: folder.id,
        roleId: claimRole.id,
        canView: true,
        canClaim: true,
        canReview: true,
        canAdmin: true,
      },
    });
    asActor(memberClaim);
    const grantedCreate = await createTaskAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-open-granted`,
      }),
    );
    assert.equal(grantedCreate.ok, true, grantedCreate.ok ? "" : grantedCreate.error);
    const grantedClaim = await claimTaskAction(
      null,
      form({ workspaceId, taskId: task.id }),
    );
    assert.equal(grantedClaim.ok, true, grantedClaim.ok ? "" : grantedClaim.error);
  });

  it("alwaysAccessible creator without a grant cannot comment or edit", async () => {
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-creator`,
        hideFromUnauthorized: false,
        alwaysAccessible: true,
      },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-creator-task`,
        createdById: alwaysAccessMember.userId,
      },
    });
    asActor(alwaysAccessMember);
    const posted = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body: "creator view only" }),
    );
    assert.equal(posted.ok, false);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: task.id,
        name: "creator-edit",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.name, `${stamp}-always-creator-task`);
  });

  it("alwaysAccessible ancestor creator without a grant cannot comment or edit; holder can", async () => {
    const parent = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-aa-ancestor`,
        hideFromUnauthorized: true,
        alwaysAccessible: true,
      },
    });
    const viewRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-view` },
    });
    const claimRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-claim` },
    });
    const creatorMembership = await prisma.membership.findUniqueOrThrow({
      where: {
        workspaceId_userId: {
          workspaceId,
          userId: alwaysAccessMember.userId,
        },
      },
    });
    await prisma.membershipRole.create({
      data: { membershipId: creatorMembership.id, roleId: viewRole.id },
    });
    const child = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: parent.id,
        name: `${stamp}-aa-ancestor-child`,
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
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: child.id,
        name: `${stamp}-aa-ancestor-task`,
        createdById: alwaysAccessMember.userId,
      },
    });
    asActor(alwaysAccessMember);
    const posted = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body: "ancestor creator view only" }),
    );
    assert.equal(posted.ok, false);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: task.id,
        name: "ancestor-creator-edit",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.name, `${stamp}-aa-ancestor-task`);

    asActor(memberClaim);
    const holderComment = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body: "holder comment" }),
    );
    assert.equal(holderComment.ok, true, holderComment.ok ? "" : holderComment.error);
  });

  it("MEMBER with canClaim can remove a public tag", async () => {
    asActor(memberClaim);
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-member-tag`,
        createdById: owner.userId,
      },
    });
    const tag = await prisma.tag.create({
      data: {
        workspaceId,
        name: `${stamp}-public-tag`,
        isPublic: true,
        creatorId: owner.userId,
      },
    });
    await prisma.taskTag.create({
      data: { taskId: task.id, tagId: tag.id },
    });
    const removed = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: task.id, tagId: tag.id }),
    );
    assert.equal(removed.ok, true, removed.ok ? "" : removed.error);
    assert.equal(
      await prisma.taskTag.count({ where: { taskId: task.id, tagId: tag.id } }),
      0,
    );
  });

  it("hidden folder rename and missing folder rename share the same not-found error", async () => {
    asActor(hiddenMember);
    const hidden = await (
      await import("../app/actions/tasks")
    ).renameFolderAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId, name: "nope" }),
    );
    const missing = await (
      await import("../app/actions/tasks")
    ).renameFolderAction(
      null,
      form({ workspaceId, folderId: "missing-folder", name: "nope" }),
    );
    assert.equal(hidden.ok, false);
    assert.equal(missing.ok, false);
    if (!hidden.ok && !missing.ok) assert.equal(hidden.error, missing.error);
  });

  it("hidden and missing stay indistinguishable across folder, calendar, detail, comments, and tags", async () => {
    const { moveCalendarItemAction } = await import("../app/actions/calendar");
    const { assertCanAccessFolder } = await import("./folder-access");
    asActor(hiddenMember);

    const hiddenFolder = await assertCanAccessFolder({
      workspaceId,
      folderId: hiddenFolderId,
      membershipId: hiddenMember.membershipId,
      membershipRole: hiddenMember.role,
    });
    const missingFolder = await assertCanAccessFolder({
      workspaceId,
      folderId: "missing-folder",
      membershipId: hiddenMember.membershipId,
      membershipRole: hiddenMember.role,
    });
    assert.equal(hiddenFolder.ok, false);
    assert.equal(missingFolder.ok, false);
    if (!hiddenFolder.ok && !missingFolder.ok) {
      assert.equal(hiddenFolder.error, missingFolder.error);
    }

    const hiddenMove = await moveFolderAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId, parentId: "" }),
    );
    const missingMove = await moveFolderAction(
      null,
      form({ workspaceId, folderId: "missing-folder", parentId: "" }),
    );
    assert.equal(hiddenMove.ok, false);
    assert.equal(missingMove.ok, false);
    if (!hiddenMove.ok && !missingMove.ok) {
      assert.equal(hiddenMove.error, missingMove.error);
    }

    const hiddenDelete = await deleteFolderAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId }),
    );
    const missingDelete = await deleteFolderAction(
      null,
      form({ workspaceId, folderId: "missing-folder" }),
    );
    assert.equal(hiddenDelete.ok, false);
    assert.equal(missingDelete.ok, false);
    if (!hiddenDelete.ok && !missingDelete.ok) {
      assert.equal(hiddenDelete.error, missingDelete.error);
    }

    const hiddenDetail = await loadTaskDetailAction(hiddenTaskId);
    const missingDetail = await loadTaskDetailAction("missing-task-id");
    assert.equal(hiddenDetail.ok, false);
    assert.equal(missingDetail.ok, false);
    if (!hiddenDetail.ok && !missingDetail.ok) {
      assert.equal(hiddenDetail.error, missingDetail.error);
      assert.deepEqual(
        Object.keys(hiddenDetail).sort(),
        Object.keys(missingDetail).sort(),
      );
      assert.equal("checklistItems" in hiddenDetail, false);
      assert.equal("comments" in hiddenDetail, false);
    }

    const hiddenComment = await postTaskCommentAction(
      null,
      form({ taskId: hiddenTaskId, body: "nope" }),
    );
    const missingComment = await postTaskCommentAction(
      null,
      form({ taskId: "missing-task-id", body: "nope" }),
    );
    assert.equal(hiddenComment.ok, false);
    assert.equal(missingComment.ok, false);
    if (!hiddenComment.ok && !missingComment.ok) {
      assert.equal(hiddenComment.error, missingComment.error);
    }

    const hiddenCalendar = await moveCalendarItemAction(
      "task",
      hiddenTaskId,
      "2026-12-26",
    );
    const missingCalendar = await moveCalendarItemAction(
      "task",
      "missing-task-id",
      "2026-12-26",
    );
    assert.equal(hiddenCalendar.ok, false);
    assert.equal(missingCalendar.ok, false);
    if (!hiddenCalendar.ok && !missingCalendar.ok) {
      assert.equal(hiddenCalendar.error, missingCalendar.error);
    }

    const tag = await prisma.tag.create({
      data: {
        workspaceId,
        name: `${stamp}-hidden-oracle-tag`,
        isPublic: true,
        creatorId: owner.userId,
      },
    });
    await prisma.taskTag.create({
      data: { taskId: hiddenTaskId, tagId: tag.id },
    });
    const hiddenTag = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId, tagId: tag.id }),
    );
    const missingTag = await removeTaskTagAction(
      null,
      form({ workspaceId, taskId: "missing-task-id", tagId: tag.id }),
    );
    assert.equal(hiddenTag.ok, false);
    assert.equal(missingTag.ok, false);
    if (!hiddenTag.ok && !missingTag.ok) {
      assert.equal(hiddenTag.error, missingTag.error);
    }

    const { undoDeleteTaskAction } = await import("../app/actions/tasks");
    const { deleteCompletedTasksAction } = await import(
      "../app/actions/plan-remainder"
    );
    const hiddenAssign = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: hiddenTaskId,
        assignTo: hiddenMember.userId,
      }),
    );
    const missingAssign = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: "missing-task-id",
        assignTo: hiddenMember.userId,
      }),
    );
    assert.equal(hiddenAssign.ok, false);
    assert.equal(missingAssign.ok, false);
    if (!hiddenAssign.ok && !missingAssign.ok) {
      assert.equal(hiddenAssign.error, missingAssign.error);
    }
    const hiddenReview = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId, decision: "approve" }),
    );
    const missingReview = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id", decision: "approve" }),
    );
    assert.equal(hiddenReview.ok, false);
    assert.equal(missingReview.ok, false);
    if (!hiddenReview.ok && !missingReview.ok) {
      assert.equal(hiddenReview.error, missingReview.error);
    }
    const hiddenUndoComplete = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingUndoComplete = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenUndoComplete.ok, false);
    assert.equal(missingUndoComplete.ok, false);
    if (!hiddenUndoComplete.ok && !missingUndoComplete.ok) {
      assert.equal(hiddenUndoComplete.error, missingUndoComplete.error);
    }
    const hiddenReopen = await reopenCompletedTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingReopen = await reopenCompletedTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenReopen.ok, false);
    assert.equal(missingReopen.ok, false);
    if (!hiddenReopen.ok && !missingReopen.ok) {
      assert.equal(hiddenReopen.error, missingReopen.error);
    }
    const hiddenUndoDelete = await undoDeleteTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingUndoDelete = await undoDeleteTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenUndoDelete.ok, false);
    assert.equal(missingUndoDelete.ok, false);
    if (!hiddenUndoDelete.ok && !missingUndoDelete.ok) {
      assert.equal(hiddenUndoDelete.error, missingUndoDelete.error);
    }
    const hiddenCompletedDelete = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId }),
    );
    const missingCompletedDelete = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: "missing-folder" }),
    );
    assert.equal(hiddenCompletedDelete.ok, false);
    assert.equal(missingCompletedDelete.ok, false);
    if (!hiddenCompletedDelete.ok && !missingCompletedDelete.ok) {
      assert.equal(hiddenCompletedDelete.error, missingCompletedDelete.error);
    }
  });

  it("non-member hidden and missing paths share the same not-found error", async () => {
    const { moveCalendarItemAction } = await import("../app/actions/calendar");
    const stranger = await makeUser("stranger");
    const token = randomSessionToken();
    await prisma.session.create({
      data: {
        token,
        userId: stranger.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    sessionToken = token;
    const hiddenDetail = await loadTaskDetailAction(hiddenTaskId);
    const missingDetail = await loadTaskDetailAction("missing-task-id");
    assert.equal(hiddenDetail.ok, false);
    assert.equal(missingDetail.ok, false);
    if (!hiddenDetail.ok && !missingDetail.ok) {
      assert.equal(hiddenDetail.error, missingDetail.error);
    }
    const hiddenMove = await moveFolderAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId, parentId: "" }),
    );
    const missingMove = await moveFolderAction(
      null,
      form({ workspaceId, folderId: "missing-folder", parentId: "" }),
    );
    assert.equal(hiddenMove.ok, false);
    assert.equal(missingMove.ok, false);
    if (!hiddenMove.ok && !missingMove.ok) {
      assert.equal(hiddenMove.error, missingMove.error);
    }
    const hiddenCalendar = await moveCalendarItemAction(
      "task",
      hiddenTaskId,
      "2026-12-26",
    );
    const missingCalendar = await moveCalendarItemAction(
      "task",
      "missing-task-id",
      "2026-12-26",
    );
    assert.equal(hiddenCalendar.ok, false);
    assert.equal(missingCalendar.ok, false);
    if (!hiddenCalendar.ok && !missingCalendar.ok) {
      assert.equal(hiddenCalendar.error, missingCalendar.error);
    }
    const hiddenAssign = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: hiddenTaskId,
        assignTo: stranger.id,
      }),
    );
    const missingAssign = await assignTaskAction(
      null,
      form({
        workspaceId,
        taskId: "missing-task-id",
        assignTo: stranger.id,
      }),
    );
    assert.equal(hiddenAssign.ok, false);
    assert.equal(missingAssign.ok, false);
    if (!hiddenAssign.ok && !missingAssign.ok) {
      assert.equal(hiddenAssign.error, missingAssign.error);
    }
    const hiddenReview = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId, decision: "approve" }),
    );
    const missingReview = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id", decision: "approve" }),
    );
    assert.equal(hiddenReview.ok, false);
    assert.equal(missingReview.ok, false);
    if (!hiddenReview.ok && !missingReview.ok) {
      assert.equal(hiddenReview.error, missingReview.error);
    }
    const { undoDeleteTaskAction, renameFolderAction: renameFolder } =
      await import("../app/actions/tasks");
    const hiddenUndoDelete = await undoDeleteTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingUndoDelete = await undoDeleteTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenUndoDelete.ok, false);
    assert.equal(missingUndoDelete.ok, false);
    if (!hiddenUndoDelete.ok && !missingUndoDelete.ok) {
      assert.equal(hiddenUndoDelete.error, missingUndoDelete.error);
    }
    const hiddenUndoComplete = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingUndoComplete = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenUndoComplete.ok, false);
    assert.equal(missingUndoComplete.ok, false);
    if (!hiddenUndoComplete.ok && !missingUndoComplete.ok) {
      assert.equal(hiddenUndoComplete.error, missingUndoComplete.error);
    }
    const hiddenReopen = await reopenCompletedTaskAction(
      null,
      form({ workspaceId, taskId: hiddenTaskId }),
    );
    const missingReopen = await reopenCompletedTaskAction(
      null,
      form({ workspaceId, taskId: "missing-task-id" }),
    );
    assert.equal(hiddenReopen.ok, false);
    assert.equal(missingReopen.ok, false);
    if (!hiddenReopen.ok && !missingReopen.ok) {
      assert.equal(hiddenReopen.error, missingReopen.error);
    }
    const hiddenRename = await renameFolder(
      null,
      form({ workspaceId, folderId: hiddenFolderId, name: "nope" }),
    );
    const missingRename = await renameFolder(
      null,
      form({ workspaceId, folderId: "missing-folder", name: "nope" }),
    );
    assert.equal(hiddenRename.ok, false);
    assert.equal(missingRename.ok, false);
    if (!hiddenRename.ok && !missingRename.ok) {
      assert.equal(hiddenRename.error, missingRename.error);
    }
    asActor(hiddenMember);
  });

  it("alwaysAccessible grant holder can comment and delete-own still needs claim or admin", async () => {
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-comment`,
        hideFromUnauthorized: false,
        alwaysAccessible: true,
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
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `${stamp}-always-comment-task`,
        createdById: owner.userId,
      },
    });
    asActor(memberClaim);
    const posted = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body: "holder comment" }),
    );
    assert.equal(posted.ok, true, posted.ok ? "" : posted.error);

    asActor(alwaysAccessMember);
    const seeded = await prisma.taskComment.create({
      data: {
        taskId: task.id,
        authorId: alwaysAccessMember.userId,
        body: "view only own",
      },
    });
    const deleted = await deleteTaskCommentAction(
      null,
      form({ commentId: seeded.id }),
    );
    assert.equal(deleted.ok, false);
    const still = await prisma.taskComment.findUniqueOrThrow({
      where: { id: seeded.id },
    });
    assert.equal(still.deletedAt, null);
  });

  it("review and admin grants under an open parent pass", async () => {
    const parent = await prisma.folder.create({
      data: { workspaceId, name: `${stamp}-open-parent` },
    });
    const child = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: parent.id,
        name: `${stamp}-review-child`,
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
            canReview: true,
            canAdmin: true,
          },
        },
      },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: child.id,
        name: `${stamp}-open-parent-review`,
        createdById: owner.userId,
        assigneeId: memberClaim.userId,
        status: "IN_REVIEW",
        completionComment: "ready",
      },
    });
    asActor(memberClaim);
    const reviewed = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: task.id, decision: "approve" }),
    );
    assert.equal(reviewed.ok, true, reviewed.ok ? "" : reviewed.error);
    const renamed = await renameFolderAction(
      null,
      form({ workspaceId, folderId: child.id, name: `${stamp}-review-child-renamed` }),
    );
    assert.equal(renamed.ok, true, renamed.ok ? "" : renamed.error);
  });

  it("child canReview under an alwaysAccessible parent passes for the holder", async () => {
    const reviewRole = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-aa-child-review` },
    });
    const reviewer = await makeMember(
      (await makeUser("aa-child-reviewer")).id,
      "MEMBER",
      reviewRole.id,
    );
    const parent = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-aa-parent`,
        hideFromUnauthorized: true,
        alwaysAccessible: true,
      },
    });
    const child = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: parent.id,
        name: `${stamp}-aa-review-child`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: reviewRole.id,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: child.id,
        name: `${stamp}-aa-child-review-task`,
        createdById: owner.userId,
        assigneeId: memberClaim.userId,
        status: "IN_REVIEW",
        completionComment: "ready",
      },
    });
    asActor(reviewer);
    const reviewed = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: task.id, decision: "approve" }),
    );
    assert.equal(reviewed.ok, true, reviewed.ok ? "" : reviewed.error);
    const blocked = await prisma.task.create({
      data: {
        workspaceId,
        folderId: child.id,
        name: `${stamp}-aa-child-review-blocked`,
        createdById: owner.userId,
        assigneeId: memberClaim.userId,
        status: "IN_REVIEW",
        completionComment: "ready",
      },
    });
    asActor(alwaysAccessMember);
    const denied = await reviewTaskAction(
      null,
      form({ workspaceId, taskId: blocked.id, decision: "approve" }),
    );
    assert.equal(denied.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({
      where: { id: blocked.id },
    });
    assert.equal(stored.status, "IN_REVIEW");
  });

  it("double undoBatch restores the batch once", async () => {
    const { deleteCompletedTasksAction, undoBatchAction } = await import(
      "../app/actions/plan-remainder"
    );
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-double-undo`,
        createdById: editorClaim.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(editorClaim);
    const deleted = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: openFolderId }),
    );
    assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.error);
    const batch = await prisma.undoBatch.findFirstOrThrow({
      where: {
        workspaceId,
        actorId: editorClaim.userId,
        kind: "completed_tasks",
      },
      orderBy: { createdAt: "desc" },
    });
    const [first, second] = await Promise.all([
      undoBatchAction(null, form({ undoId: batch.id })),
      undoBatchAction(null, form({ undoId: batch.id })),
    ]);
    const wins = [first, second].filter((result) => result.ok);
    assert.equal(wins.length, 1);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: done.id } });
    assert.equal(stored.deletedAt, null);
  });

  it("completer undo fails after the claim grant is removed", async () => {
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: hiddenFolderId,
        name: `${stamp}-completer-undo`,
        createdById: memberClaim.userId,
        assigneeId: memberClaim.userId,
        status: "DONE",
        completedAt: new Date(),
        completedById: memberClaim.userId,
        completedFromStatus: "CLAIMED",
      },
    });
    await prisma.membershipRole.deleteMany({
      where: { membershipId: memberClaim.membershipId },
    });
    asActor(memberClaim);
    const undone = await undoCompleteTaskAction(
      null,
      form({ workspaceId, taskId: task.id }),
    );
    assert.equal(undone.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(stored.status, "DONE");
    await prisma.membershipRole.create({
      data: {
        membershipId: memberClaim.membershipId,
        roleId: (
          await prisma.workspaceRole.findFirstOrThrow({
            where: { workspaceId, name: `${stamp}-claim` },
          })
        ).id,
      },
    });
  });

  it("completed-delete undo is denied after the actor is revoked", async () => {
    const { deleteCompletedTasksAction, undoBatchAction } = await import(
      "../app/actions/plan-remainder"
    );
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-undo-revoke`,
        createdById: editorClaim.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(editorClaim);
    const deleted = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: openFolderId }),
    );
    assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.error);
    const batch = await prisma.undoBatch.findFirstOrThrow({
      where: { workspaceId, actorId: editorClaim.userId, kind: "completed_tasks" },
      orderBy: { createdAt: "desc" },
    });
    await prisma.membership.delete({ where: { id: editorClaim.membershipId } });
    const undone = await undoBatchAction(null, form({ undoId: batch.id }));
    assert.equal(undone.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: done.id } });
    assert.ok(stored.deletedAt);
    await prisma.membership.create({
      data: {
        id: editorClaim.membershipId,
        workspaceId,
        userId: editorClaim.userId,
        role: "EDITOR",
      },
    });
    const claimRole = await prisma.workspaceRole.findFirstOrThrow({
      where: { workspaceId, name: `${stamp}-claim` },
    });
    await prisma.membershipRole.create({
      data: { membershipId: editorClaim.membershipId, roleId: claimRole.id },
    });
  });

  it("completed-delete undo is denied once the task is out of the actor's reach", async () => {
    const { deleteCompletedTasksAction, undoBatchAction } = await import(
      "../app/actions/plan-remainder"
    );
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-undo-reach`,
        createdById: editorClaim.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(editorClaim);
    const deleted = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: openFolderId }),
    );
    assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.error);
    const batch = await prisma.undoBatch.findFirstOrThrow({
      where: { workspaceId, actorId: editorClaim.userId, kind: "completed_tasks" },
      orderBy: { createdAt: "desc" },
    });
    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: `${stamp}-nobody` },
    });
    const locked = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-out-of-reach`,
        hideFromUnauthorized: true,
        requiredRoles: { create: { roleId: role.id, canView: true } },
      },
    });
    await prisma.task.update({
      where: { id: done.id },
      data: { folderId: locked.id, createdById: owner.userId },
    });
    const undone = await undoBatchAction(null, form({ undoId: batch.id }));
    assert.equal(undone.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: done.id } });
    assert.ok(stored.deletedAt);
  });

  it("comment edit/delete, undoBatch, and completed-batch stay indistinguishable", async () => {
    asActor(owner);
    const comment = await prisma.taskComment.create({
      data: {
        taskId: hiddenTaskId,
        authorId: owner.userId,
        body: "secret comment",
      },
    });
    asActor(hiddenMember);
    const hiddenEdit = await editTaskCommentAction(
      null,
      form({ commentId: comment.id, body: "leaked" }),
    );
    const missingEdit = await editTaskCommentAction(
      null,
      form({ commentId: "missing-comment", body: "leaked" }),
    );
    const hiddenDelete = await deleteTaskCommentAction(
      null,
      form({ commentId: comment.id }),
    );
    const missingDelete = await deleteTaskCommentAction(
      null,
      form({ commentId: "missing-comment" }),
    );
    assert.equal(hiddenEdit.ok, false);
    assert.equal(missingEdit.ok, false);
    assert.equal(hiddenDelete.ok, false);
    assert.equal(missingDelete.ok, false);
    if (!hiddenEdit.ok && !missingEdit.ok) {
      assert.equal(hiddenEdit.error, missingEdit.error);
      assert.deepEqual(Object.keys(hiddenEdit).sort(), Object.keys(missingEdit).sort());
    }
    if (!hiddenDelete.ok && !missingDelete.ok) {
      assert.equal(hiddenDelete.error, missingDelete.error);
    }
    const still = await prisma.taskComment.findUniqueOrThrow({
      where: { id: comment.id },
    });
    assert.equal(still.body, "secret comment");

    asActor(owner);
    await deleteTaskCommentAction(null, form({ commentId: comment.id }));
    const editAfterDelete = await editTaskCommentAction(
      null,
      form({ commentId: comment.id, body: "restored" }),
    );
    assert.equal(editAfterDelete.ok, false);
    const deleted = await prisma.taskComment.findUniqueOrThrow({
      where: { id: comment.id },
    });
    assert.equal(deleted.body, "");
    assert.ok(deleted.deletedAt);
    const detailAfterDelete = await loadTaskDetailAction(comment.taskId);
    assert.equal(detailAfterDelete.ok, true);
    if (detailAfterDelete.ok) {
      const payload = JSON.stringify(detailAfterDelete);
      assert.equal(payload.includes("secret comment"), false);
      const deletedComment = detailAfterDelete.comments.find(
        (row) => row.id === comment.id,
      );
      assert.equal(deletedComment?.body ?? "", "");
    }

    const { undoBatchAction, deleteCompletedTasksAction } = await import(
      "../app/actions/plan-remainder"
    );
    const done = await prisma.task.create({
      data: {
        workspaceId,
        folderId: hiddenFolderId,
        name: `${stamp}-hidden-done`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    asActor(hiddenMember);
    const hiddenCompleted = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: hiddenFolderId }),
    );
    const missingCompleted = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: "missing-folder" }),
    );
    assert.equal(hiddenCompleted.ok, false);
    assert.equal(missingCompleted.ok, false);
    if (!hiddenCompleted.ok && !missingCompleted.ok) {
      assert.equal(hiddenCompleted.error, missingCompleted.error);
    }

    asActor(owner);
    const visibleDone = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-open-done`,
        createdById: owner.userId,
        status: "DONE",
        completedAt: new Date(),
      },
    });
    const batchDelete = await deleteCompletedTasksAction(
      null,
      form({ workspaceId, folderId: openFolderId }),
    );
    assert.equal(batchDelete.ok, true, batchDelete.ok ? "" : batchDelete.error);
    const batch = await prisma.undoBatch.findFirstOrThrow({
      where: { workspaceId, actorId: owner.userId, kind: "completed_tasks" },
      orderBy: { createdAt: "desc" },
    });
    const stranger = await prisma.user.create({
      data: { username: `${stamp}-undo-stranger`, passwordHash: "test-hash" },
    });
    const strangerToken = randomSessionToken();
    await prisma.session.create({
      data: {
        token: strangerToken,
        userId: stranger.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    sessionToken = strangerToken;
    const nonMemberUndo = await undoBatchAction(null, form({ undoId: batch.id }));
    const missingUndo = await undoBatchAction(
      null,
      form({ undoId: "missing-undo" }),
    );
    assert.equal(nonMemberUndo.ok, false);
    assert.equal(missingUndo.ok, false);
    if (!nonMemberUndo.ok && !missingUndo.ok) {
      assert.equal(nonMemberUndo.error, missingUndo.error);
      assert.deepEqual(
        Object.keys(nonMemberUndo).sort(),
        Object.keys(missingUndo).sort(),
      );
    }
    await prisma.undoBatch.update({
      where: { id: batch.id },
      data: { payload: JSON.stringify({ taskIds: [] }) },
    });
    asActor(owner);
    const emptyUndo = await undoBatchAction(null, form({ undoId: batch.id }));
    assert.equal(emptyUndo.ok, false);
    await prisma.undoBatch.update({
      where: { id: batch.id },
      data: {
        payload: JSON.stringify({
          taskIds: [visibleDone.id, "missing-subset-id"],
        }),
      },
    });
    const subsetUndo = await undoBatchAction(null, form({ undoId: batch.id }));
    assert.equal(subsetUndo.ok, false);
    const storedDone = await prisma.task.findUniqueOrThrow({
      where: { id: visibleDone.id },
    });
    assert.ok(storedDone.deletedAt);
    void done;
  });

  it("editor cannot bypass a locked in-review task", async () => {
    const locked = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-locked-editor`,
        createdById: memberClaim.userId,
        status: "IN_REVIEW",
        assigneeId: memberClaim.userId,
      },
    });
    asActor(editorClaim);
    const edited = await updateTaskAction(
      null,
      form({
        workspaceId,
        taskId: locked.id,
        name: "editor-bypass",
        description: "",
        priority: "MEDIUM",
      }),
    );
    assert.equal(edited.ok, false);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: locked.id } });
    assert.equal(stored.name, locked.name);
  });

  it("comment notify retry does not create a second mention", async () => {
    asActor(owner);
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId: openFolderId,
        name: `${stamp}-mention-retry`,
        createdById: owner.userId,
      },
    });
    const body = "please look @everyone";
    const first = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body }),
    );
    assert.equal(first.ok, true, first.ok ? "" : first.error);
    const retry = await postTaskCommentAction(
      null,
      form({ taskId: task.id, body }),
    );
    assert.equal(retry.ok, true, retry.ok ? "" : retry.error);
    assert.equal(
      await prisma.taskComment.count({
        where: { taskId: task.id, body, deletedAt: null },
      }),
      1,
    );
    assert.equal(
      await prisma.notification.count({
        where: {
          userId: memberClaim.userId,
          type: "TASK_MENTION",
          meta: { contains: task.id },
        },
      }),
      1,
    );
  });
});
