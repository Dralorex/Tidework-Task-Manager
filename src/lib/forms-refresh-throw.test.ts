import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import {
  formActionError,
  formActionFailed,
  inlineFormResult,
  inlineFormSignals,
} from "./form-action-result";
import { matrixGrantFor } from "./folder-permissions";
import { notificationShowsTaskCopy } from "./notification-task-copy";
import { sameMemberConflict, selectedFromMembers } from "./approval-dirty";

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
const stamp = `forms_${Date.now()}`;

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

describe("commit-then-refresh forms", () => {
  it("treats a null action result as failure, not success", () => {
    assert.equal(formActionFailed(null), true);
    assert.equal(formActionFailed(undefined), true);
    assert.equal(formActionFailed({ ok: false, error: "Nope." }), true);
    assert.equal(formActionFailed({ ok: true }), false);
    assert.equal(formActionError(null, "Try again."), "Try again.");
    assert.equal(formActionError({ ok: false, error: "Nope." }, "Try again."), "Nope.");
    assert.equal(formActionError({ ok: true }, "Try again."), null);
    assert.deepEqual(inlineFormResult(null), {
      ok: false,
      error: "Something went wrong. Try again.",
    });
    assert.equal(inlineFormResult({ ok: true }).ok, true);
    const failed = inlineFormSignals({ result: null });
    assert.equal(failed.ok, false);
    assert.equal(failed.saved, false);
    assert.equal(failed.toast, null);
    const toasted = inlineFormSignals({
      result: { ok: true },
      successMessage: "Saved.",
    });
    assert.equal(toasted.toast, "Saved.");
    assert.equal(toasted.saved, false);
    const refreshThrow = inlineFormSignals({
      result: { ok: true },
      refreshThrew: true,
    });
    assert.equal(refreshThrow.ok, true);
    assert.equal(refreshThrow.locked, false);
    assert.equal(refreshThrow.saved, false);
  });

  it("keeps a child review grant visible under an always-accessible parent", () => {
    const folders = [
      {
        id: "parent",
        parentId: null,
        restricted: false,
        alwaysAccessible: true,
      },
      {
        id: "child",
        parentId: "parent",
        restricted: true,
        alwaysAccessible: false,
      },
    ];
    const grants = [
      {
        folderId: "child",
        roleId: "role-a",
        canView: true,
        canClaim: true,
        canReview: true,
        canAdmin: false,
      },
    ];
    const grant = matrixGrantFor(folders[1]!, "role-a", grants, folders);
    assert.equal(grant.canReview, true);
    assert.equal(grant.canClaim, true);
  });

  it("redacts legacy notifications whose taskId is missing", () => {
    assert.equal(
      notificationShowsTaskCopy({
        taskId: undefined,
        task: null,
        canSeeFolder: true,
      }),
      false,
    );
    assert.equal(
      notificationShowsTaskCopy({
        taskId: null,
        task: null,
        canSeeFolder: true,
        taskAlert: false,
      }),
      false,
    );
  });

  it("surfaces a same-member approval conflict", () => {
    const first = [{ userId: "a", membershipId: "ma", mustSendApproval: true }];
    const second = [{ userId: "a", membershipId: "ma", mustSendApproval: false }];
    assert.equal(
      sameMemberConflict({
        current: new Set<string>(),
        previousBaseline: selectedFromMembers(first),
        members: second,
      }),
      "a",
    );
  });
});

describe(
  "named forms commit once",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    let ownerId = "";
    let workspaceId = "";
    let folderId = "";
    let taskId = "";
    let ownerToken = "";

    before(async () => {
      const owner = await prisma.user.create({
        data: { username: `${stamp}_owner`, passwordHash: "x" },
      });
      ownerId = owner.id;
      ownerToken = randomSessionToken();
      await prisma.session.create({
        data: {
          token: ownerToken,
          userId: owner.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const workspace = await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: owner.id,
          memberships: { create: { userId: owner.id, role: "OWNER" } },
        },
      });
      workspaceId = workspace.id;
      folderId = (
        await prisma.folder.create({
          data: { workspaceId, name: `${stamp}-folder` },
        })
      ).id;
      taskId = (
        await prisma.task.create({
          data: {
            workspaceId,
            folderId,
            name: `${stamp}-task`,
            createdById: owner.id,
            status: "CLAIMED",
            assigneeId: owner.id,
          },
        })
      ).id;
    });

    after(async () => {
      sessionToken = "";
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("refresh-throw and null-result leave one record and one signal on every named form", async () => {
      sessionToken = ownerToken;
      const { updateTaskAction, deleteTaskAction, reviewTaskAction, toggleChecklistItemAction, undoCompleteTaskAction } =
        await import("../app/actions/tasks");
      const { postTaskCommentAction } = await import("../app/actions/task-comments");
      const { updateApprovalRequiredAction } = await import("../app/actions/workspaces");
      const { setFolderRolePermissionsAction } = await import("../app/actions/roles");
      const { renameFolderAction } = await import("../app/actions/tasks");

      const named: Array<{
        name: string;
        run: () => Promise<{ ok: boolean; error?: string } | null>;
        count: () => Promise<number>;
      }> = [
        {
          name: "task-row update",
          run: () =>
            updateTaskAction(
              null,
              form({
                workspaceId,
                taskId,
                name: `${stamp}-renamed`,
                description: "",
                priority: "MEDIUM",
                dueDate: "",
              }),
            ),
          count: async () =>
            prisma.task.count({
              where: { id: taskId, name: `${stamp}-renamed` },
            }),
        },
        {
          name: "discussion",
          run: () =>
            postTaskCommentAction(
              null,
              form({ taskId, body: `${stamp}-comment` }),
            ),
          count: async () =>
            prisma.taskComment.count({
              where: { taskId, body: `${stamp}-comment` },
            }),
        },
        {
          name: "checklist",
          run: async () => {
            const { addChecklistItemAction } = await import("../app/actions/tasks");
            return addChecklistItemAction(
              null,
              form({ workspaceId, taskId, label: `${stamp}-check` }),
            );
          },
          count: async () =>
            prisma.taskChecklistItem.count({
              where: { taskId, label: `${stamp}-check` },
            }),
        },
        {
          name: "folder-actions",
          run: () =>
            renameFolderAction(
              null,
              form({ workspaceId, folderId, name: `${stamp}-folder-renamed` }),
            ),
          count: async () =>
            prisma.folder.count({
              where: { id: folderId, name: `${stamp}-folder-renamed` },
            }),
        },
      ];

      for (const entry of named) {
        const first = await entry.run();
        const signals = inlineFormSignals({ result: first });
        assert.equal(signals.ok, true, `${entry.name} ${signals.ok ? "" : signals.error}`);
        assert.equal(signals.saved || Boolean(signals.toast), true);
        assert.equal(await entry.count(), 1);
        const refreshThrow = inlineFormSignals({
          result: first,
          refreshThrew: true,
        });
        assert.equal(refreshThrow.locked, false);
        assert.equal(refreshThrow.saved, false);
        if (entry.name === "task-row update" || entry.name === "folder-actions") {
          const retry = await entry.run();
          inlineFormSignals({ result: retry });
          assert.equal(await entry.count(), 1);
        }
      }

      const membership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId, userId: ownerId } },
      });
      const approval = new FormData();
      approval.set("workspaceId", workspaceId);
      approval.append("memberId", ownerId);
      approval.append("membershipId", membership.id);
      approval.append("mustSendApproval", ownerId);
      const approvalResult = await updateApprovalRequiredAction(null, approval);
      const approvalSignals = inlineFormSignals({ result: approvalResult });
      assert.equal(approvalSignals.ok, true, approvalSignals.ok ? "" : approvalSignals.error);
      const ownerAfter = await prisma.membership.findUniqueOrThrow({
        where: { id: membership.id },
      });
      assert.equal(ownerAfter.mustSendApproval, true);

      const role = await prisma.workspaceRole.create({
        data: { workspaceId, name: `${stamp}-role` },
      });
      const otherRole = await prisma.workspaceRole.create({
        data: { workspaceId, name: `${stamp}-other-role` },
      });
      const grantFolder = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-grant-folder`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: otherRole.id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      });
      const grantForm = {
        workspaceId,
        folderId: grantFolder.id,
        roleId: role.id,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
        expectedUpdatedAt: grantFolder.updatedAt.toISOString(),
      };
      const grant = await setFolderRolePermissionsAction(null, form(grantForm));
      if (!grant.ok && "needsConfirm" in grant && grant.needsConfirm) {
        const confirmed = await setFolderRolePermissionsAction(
          null,
          form({
            ...grantForm,
            confirmRestrict: grant.confirmKey ?? "",
          }),
        );
        assert.equal(
          inlineFormSignals({ result: confirmed }).ok,
          true,
          confirmed.ok ? "" : confirmed.error,
        );
      } else {
        assert.equal(
          inlineFormSignals({ result: grant }).ok,
          true,
          grant.ok ? "" : grant.error,
        );
      }
      const savedGrant = await prisma.folderRole.findUnique({
        where: {
          folderId_roleId: { folderId: grantFolder.id, roleId: role.id },
        },
      });
      assert.equal(savedGrant?.canView, true);
      assert.equal(savedGrant?.canClaim, true);
      assert.equal(savedGrant?.canReview, true);
      const grantFolderAfter = await prisma.folder.findUniqueOrThrow({
        where: { id: grantFolder.id },
      });
      assert.equal(grantFolderAfter.hideFromUnauthorized, true);

      const submitter = await prisma.user.create({
        data: { username: `${stamp}_submitter`, passwordHash: "x" },
      });
      await prisma.membership.create({
        data: { workspaceId, userId: submitter.id, role: "MEMBER" },
      });
      await prisma.task.update({
        where: { id: taskId },
        data: {
          status: "IN_REVIEW",
          completionComment: "ready",
          assigneeId: submitter.id,
          createdById: submitter.id,
        },
      });
      const sentBack = await reviewTaskAction(
        null,
        form({
          workspaceId,
          taskId,
          decision: "reopen",
          reason: "needs work",
        }),
      );
      assert.equal(
        inlineFormSignals({ result: sentBack }).ok,
        true,
        sentBack && !sentBack.ok ? sentBack.error : "",
      );
      const afterSendBack = await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
      });
      assert.equal(afterSendBack.status, "CLAIMED");

      const item = await prisma.taskChecklistItem.findFirstOrThrow({
        where: { taskId, label: `${stamp}-check` },
      });
      const toggled = await toggleChecklistItemAction(
        null,
        form({ workspaceId, taskId, itemId: item.id }),
      );
      assert.equal(inlineFormSignals({ result: toggled }).ok, true);

      await prisma.task.update({
        where: { id: taskId },
        data: { status: "DONE", completedAt: new Date() },
      });
      const undone = await undoCompleteTaskAction(
        null,
        form({ workspaceId, taskId }),
      );
      assert.equal(inlineFormSignals({ result: undone }).ok, true);

      const deleted = await deleteTaskAction(
        null,
        form({ workspaceId, taskId }),
      );
      assert.equal(inlineFormSignals({ result: deleted }).ok, true);
      assert.equal(
        await prisma.task.count({
          where: { id: taskId, deletedAt: { not: null } },
        }),
        1,
      );

      const nullSignals = inlineFormSignals({ result: null });
      assert.equal(nullSignals.ok, false);
      assert.equal(nullSignals.saved, false);
      assert.equal(nullSignals.toast, null);
    });
  },
);
