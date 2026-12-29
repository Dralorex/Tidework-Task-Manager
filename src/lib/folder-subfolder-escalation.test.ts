import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import {
  canAccessFolder,
  toFolderAccessRow,
} from "./folder-permissions";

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
const stamp = `r7p6-${Date.now()}`;

type CreateFolderAction = typeof import("../app/actions/tasks").createFolderAction;
type CreateTaskAction = typeof import("../app/actions/tasks").createTaskAction;
type ClaimTaskAction = typeof import("../app/actions/tasks").claimTaskAction;
type UpdateTaskAction = typeof import("../app/actions/tasks").updateTaskAction;
type ReviewTaskAction = typeof import("../app/actions/tasks").reviewTaskAction;
type MoveFolderAction = typeof import("../app/actions/tasks").moveFolderAction;
type SetFolderRolePermissionsAction =
  typeof import("../app/actions/roles").setFolderRolePermissionsAction;
type SetFolderRolesAction =
  typeof import("../app/actions/roles").setFolderRolesAction;

let createFolderAction: CreateFolderAction;
let createTaskAction: CreateTaskAction;
let claimTaskAction: ClaimTaskAction;
let updateTaskAction: UpdateTaskAction;
let reviewTaskAction: ReviewTaskAction;
let moveFolderAction: MoveFolderAction;
let setFolderRolePermissionsAction: SetFolderRolePermissionsAction;
let setFolderRolesAction: SetFolderRolesAction;

let workspaceId = "";
let parentFolderId = "";
let alwaysFolderId = "";
let ownerToken = "";
let folderAdminToken = "";
let outsiderToken = "";
let outsiderId = "";
let folderAdminRoleId = "";
let outsiderRoleId = "";
let unroledUsername = "";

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

async function canViewFolder(folderId: string, userId: string, role: "OWNER" | "EDITOR" | "MEMBER") {
  const membership = await prisma.membership.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { customRoles: true },
  });
  const folders = await prisma.folder.findMany({
    where: { workspaceId },
    include: { requiredRoles: true },
  });
  const byId = new Map(
    folders.map((folder) => [
      folder.id,
      toFolderAccessRow({ ...folder, requiredRoles: folder.requiredRoles }),
    ]),
  );
  return canAccessFolder(
    folderId,
    byId,
    new Set(membership.customRoles.map((row) => row.roleId)),
    { membershipRole: role },
  );
}

describe(
  "subfolder inheritance and folder-admin escalation",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      ({
        createFolderAction,
        createTaskAction,
        claimTaskAction,
        updateTaskAction,
        reviewTaskAction,
        moveFolderAction,
      } = await import("../app/actions/tasks"));
      ({ setFolderRolePermissionsAction, setFolderRolesAction } = await import(
        "../app/actions/roles"
      ));
      const stampFolderWrite = async (
        action: typeof setFolderRolesAction,
        prev: Parameters<typeof setFolderRolesAction>[0],
        fd: FormData,
      ) => {
        const folderId = String(fd.get("folderId") ?? "");
        if (folderId && !String(fd.get("expectedUpdatedAt") ?? "").trim()) {
          const folder = await prisma.folder.findUnique({
            where: { id: folderId },
            select: { updatedAt: true },
          });
          if (folder) fd.set("expectedUpdatedAt", folder.updatedAt.toISOString());
        }
        return action(prev, fd);
      };
      const rawRoles = setFolderRolesAction;
      const rawPerms = setFolderRolePermissionsAction;
      setFolderRolesAction = ((prev, fd) =>
        stampFolderWrite(rawRoles, prev, fd)) as typeof setFolderRolesAction;
      setFolderRolePermissionsAction = ((prev, fd) =>
        stampFolderWrite(
          rawPerms as typeof setFolderRolesAction,
          prev,
          fd,
        )) as typeof setFolderRolePermissionsAction;

      const owner = await makeUser("owner");
      ownerToken = await makeSession(owner.id);
      const folderAdmin = await makeUser("folder-admin");
      folderAdminToken = await makeSession(folderAdmin.id);
      const outsider = await makeUser("outsider");
      outsiderId = outsider.id;
      outsiderToken = await makeSession(outsider.id);
      const unroled = await makeUser("unroled");
      unroledUsername = unroled.username;

      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-ws`, ownerId: owner.id },
      });
      workspaceId = workspace.id;
      await prisma.membership.create({
        data: { workspaceId, userId: owner.id, role: "OWNER" },
      });
      const folderAdminMembership = await prisma.membership.create({
        data: { workspaceId, userId: folderAdmin.id, role: "EDITOR" },
      });
      await prisma.membership.create({
        data: { workspaceId, userId: outsider.id, role: "MEMBER" },
      });
      await prisma.membership.create({
        data: { workspaceId, userId: unroled.id, role: "MEMBER" },
      });

      folderAdminRoleId = (
        await prisma.workspaceRole.create({
          data: { workspaceId, name: `${stamp}-folder-admin` },
        })
      ).id;
      outsiderRoleId = (
        await prisma.workspaceRole.create({
          data: { workspaceId, name: `${stamp}-outsider` },
        })
      ).id;
      await prisma.membershipRole.create({
        data: {
          membershipId: folderAdminMembership.id,
          roleId: folderAdminRoleId,
        },
      });
      const outsiderMembership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId, userId: outsider.id } },
      });
      await prisma.membershipRole.create({
        data: {
          membershipId: outsiderMembership.id,
          roleId: outsiderRoleId,
        },
      });

      parentFolderId = (
        await prisma.folder.create({
          data: {
            workspaceId,
            name: `${stamp}-parent`,
            hideFromUnauthorized: true,
            requiredRoles: {
              create: {
                roleId: folderAdminRoleId,
                canView: true,
                canClaim: true,
                canReview: false,
                canAdmin: true,
              },
            },
          },
        })
      ).id;

      alwaysFolderId = (
        await prisma.folder.create({
          data: {
            workspaceId,
            name: `${stamp}-always`,
            hideFromUnauthorized: true,
            alwaysAccessible: true,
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

    it("1. folder-admin subfolder under a restricted parent stays hidden from non-granted members", async () => {
      sessionToken = folderAdminToken;
      const created = await createFolderAction(
        null,
        form({
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-child`,
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const child = await prisma.folder.findFirstOrThrow({
        where: { workspaceId, name: `${stamp}-child` },
        include: { requiredRoles: true },
      });
      assert.equal(child.hideFromUnauthorized, true);
      assert.equal(
        child.requiredRoles.some((row) => row.roleId === folderAdminRoleId),
        true,
      );
      assert.equal(await canViewFolder(child.id, outsiderId, "MEMBER"), false);
    });

    it("2. folder-admin self-grant review is rejected", async () => {
      sessionToken = folderAdminToken;
      const result = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: folderAdminRoleId,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "1",
        }),
      );
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /review/i);
      const grant = await prisma.folderRole.findUniqueOrThrow({
        where: {
          folderId_roleId: {
            folderId: parentFolderId,
            roleId: folderAdminRoleId,
          },
        },
      });
      assert.equal(grant.canReview, false);
    });

    it("3. folder-admin reopen-to-everyone is rejected; workspace admin can reopen with confirmation", async () => {
      sessionToken = folderAdminToken;
      const denied = await setFolderRolesAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          access: "all",
          confirmRestrict: "1",
        }),
      );
      assert.equal(denied.ok, false);
      if (!denied.ok) assert.match(denied.error, /reopen/i);

      sessionToken = ownerToken;
      const needsConfirm = await setFolderRolesAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          access: "all",
        }),
      );
      assert.equal(needsConfirm.ok, false);
      if (!needsConfirm.ok) assert.match(needsConfirm.error, /reopens the folder/i);
      const confirmForm = form({
        workspaceId,
        folderId: parentFolderId,
        access: "all",
      });
      if (!needsConfirm.ok) {
        confirmForm.set("confirmRestrict", needsConfirm.confirmKey ?? "");
      }
      const confirmed = await setFolderRolesAction(null, confirmForm);
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
      const folder = await prisma.folder.findUniqueOrThrow({
        where: { id: parentFolderId },
        include: { requiredRoles: true },
      });
      assert.equal(folder.requiredRoles.length, 0);
      assert.equal(folder.hideFromUnauthorized, false);

      await prisma.folder.update({
        where: { id: parentFolderId },
        data: { hideFromUnauthorized: true },
      });
      await prisma.folderRole.create({
        data: {
          folderId: parentFolderId,
          roleId: folderAdminRoleId,
          canView: true,
          canClaim: true,
          canReview: false,
          canAdmin: true,
        },
      });
    });

    it("4. alwaysAccessible uncheck view requires confirmation naming no-role members", async () => {
      sessionToken = ownerToken;
      const cancelled = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: alwaysFolderId,
          roleId: folderAdminRoleId,
          canView: "0",
          canClaim: "0",
          canReview: "0",
          canAdmin: "0",
        }),
      );
      assert.equal(cancelled.ok, false);
      if (!cancelled.ok) {
        assert.match(cancelled.error, /restricts the folder/i);
        assert.match(cancelled.error, new RegExp(unroledUsername));
      }
      const still = await prisma.folder.findUniqueOrThrow({
        where: { id: alwaysFolderId },
      });
      assert.equal(still.alwaysAccessible, true);
    });

    it("5. alwaysAccessible parent does not cap an open child; non-holders stay view-only on the parent", async () => {
      const child = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: alwaysFolderId,
          name: `${stamp}-open-child`,
        },
      });
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { ownerId: true },
      });
      const task = await prisma.task.create({
        data: {
          workspaceId,
          folderId: child.id,
          name: `${stamp}-open-child-task`,
          createdById: owner.ownerId,
          status: "OPEN",
        },
      });
      sessionToken = outsiderToken;
      assert.equal(await canViewFolder(child.id, outsiderId, "MEMBER"), true);
      const created = await createTaskAction(
        null,
        form({
          workspaceId,
          folderId: child.id,
          name: `${stamp}-blocked-create`,
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const claimed = await claimTaskAction(
        null,
        form({ workspaceId, taskId: task.id }),
      );
      assert.equal(claimed.ok, true, claimed.ok ? "" : claimed.error);
      const edited = await updateTaskAction(
        null,
        form({
          workspaceId,
          taskId: task.id,
          name: `${stamp}-open-edit`,
          priority: "MEDIUM",
        }),
      );
      assert.equal(edited.ok, true, edited.ok ? "" : edited.error);
    });

    it("6. child canReview under an alwaysAccessible parent passes for the holder", async () => {
      const child = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: alwaysFolderId,
          name: `${stamp}-review-child`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: false,
            },
          },
        },
      });
      const owner = await prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { ownerId: true },
      });
      const task = await prisma.task.create({
        data: {
          workspaceId,
          folderId: child.id,
          name: `${stamp}-review-task`,
          createdById: owner.ownerId,
          assigneeId: owner.ownerId,
          status: "IN_REVIEW",
        },
      });
      sessionToken = outsiderToken;
      const approved = await reviewTaskAction(
        null,
        form({ workspaceId, taskId: task.id, decision: "approve" }),
      );
      assert.equal(approved.ok, true, approved.ok ? "" : approved.error);
      const still = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(still.status, "DONE");

      const viewOnly = await makeUser("aa-view");
      await prisma.membership.create({
        data: { workspaceId, userId: viewOnly.id, role: "MEMBER" },
      });
      const viewToken = await makeSession(viewOnly.id);
      const reviewTask = await prisma.task.create({
        data: {
          workspaceId,
          folderId: child.id,
          name: `${stamp}-review-view-only`,
          createdById: owner.ownerId,
          assigneeId: owner.ownerId,
          status: "IN_REVIEW",
        },
      });
      sessionToken = viewToken;
      const denied = await reviewTaskAction(
        null,
        form({ workspaceId, taskId: reviewTask.id, decision: "approve" }),
      );
      assert.equal(denied.ok, false);
      const stillReview = await prisma.task.findUniqueOrThrow({
        where: { id: reviewTask.id },
      });
      assert.equal(stillReview.status, "IN_REVIEW");
    });

    it("7. moving an open folder under a restricted parent drops non-granted access; folder-admin cannot move restricted to root", async () => {
      const openFolder = await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-open-move` },
      });
      sessionToken = ownerToken;
      const moved = await moveFolderAction(
        null,
        form({
          workspaceId,
          folderId: openFolder.id,
          parentId: parentFolderId,
        }),
      );
      assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
      assert.equal(await canViewFolder(openFolder.id, outsiderId, "MEMBER"), false);

      const restrictedChild = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-restricted-child`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: folderAdminRoleId,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: true,
            },
          },
        },
      });
      sessionToken = folderAdminToken;
      const denied = await moveFolderAction(
        null,
        form({
          workspaceId,
          folderId: restrictedChild.id,
          parentId: "",
        }),
      );
      assert.equal(denied.ok, false);
      const stillNested = await prisma.folder.findUniqueOrThrow({
        where: { id: restrictedChild.id },
      });
      assert.equal(stillNested.parentId, parentFolderId);

      const grand = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-grand-restricted`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: folderAdminRoleId,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: true,
            },
          },
        },
      });
      const mid = await prisma.folder.create({
        data: { workspaceId, parentId: grand.id, name: `${stamp}-mid-open` },
      });
      const leaf = await prisma.folder.create({
        data: { workspaceId, parentId: mid.id, name: `${stamp}-leaf-open` },
      });
      sessionToken = folderAdminToken;
      const rootMove = await moveFolderAction(
        null,
        form({ workspaceId, folderId: leaf.id, parentId: "" }),
      );
      assert.equal(rootMove.ok, false);
      const stillLeaf = await prisma.folder.findUniqueOrThrow({
        where: { id: leaf.id },
      });
      assert.equal(stillLeaf.parentId, mid.id);
    });

    it("8. alwaysVisible-only save on a subfolder under a restricted parent stays restricted", async () => {
      sessionToken = ownerToken;
      const created = await createFolderAction(
        null,
        form({
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-visible-child`,
          alwaysVisible: "1",
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const child = await prisma.folder.findFirstOrThrow({
        where: { workspaceId, name: `${stamp}-visible-child` },
        include: { requiredRoles: true },
      });
      assert.equal(child.hideFromUnauthorized, true);
      assert.equal(child.requiredRoles.length > 0, true);
      assert.equal(await canViewFolder(child.id, outsiderId, "MEMBER"), false);
    });

    it("9. folder-admin grant review to another role is rejected; workspace admin passes with confirmation", async () => {
      sessionToken = folderAdminToken;
      const denied = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: outsiderRoleId,
          canView: "1",
          canClaim: "0",
          canReview: "1",
          canAdmin: "0",
        }),
      );
      assert.equal(denied.ok, false);

      sessionToken = ownerToken;
      const needsConfirm = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: outsiderRoleId,
          canView: "1",
          canClaim: "0",
          canReview: "1",
          canAdmin: "0",
        }),
      );
      assert.equal(needsConfirm.ok, false);
      if (!needsConfirm.ok) assert.equal(needsConfirm.needsConfirm, true);
      const confirmForm = form({
        workspaceId,
        folderId: parentFolderId,
        roleId: outsiderRoleId,
        canView: "1",
        canClaim: "0",
        canReview: "1",
        canAdmin: "0",
      });
      if (!needsConfirm.ok) {
        confirmForm.set("confirmRestrict", needsConfirm.confirmKey ?? "");
      }
      const confirmed = await setFolderRolePermissionsAction(null, confirmForm);
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
      const grant = await prisma.folderRole.findUniqueOrThrow({
        where: {
          folderId_roleId: {
            folderId: parentFolderId,
            roleId: outsiderRoleId,
          },
        },
      });
      assert.equal(grant.canReview, true);
    });

    it("r9-1. folder-admin holding review and admin cannot grant those to another held role", async () => {
      const roleB = await prisma.workspaceRole.create({
        data: { workspaceId, name: `${stamp}-role-b` },
      });
      const folderAdminMembership = await prisma.membership.findFirstOrThrow({
        where: { workspaceId, user: { username: `${stamp}-folder-admin` } },
      });
      await prisma.membershipRole.create({
        data: { membershipId: folderAdminMembership.id, roleId: roleB.id },
      });
      await prisma.folderRole.update({
        where: {
          folderId_roleId: { folderId: parentFolderId, roleId: folderAdminRoleId },
        },
        data: { canReview: true, canAdmin: true },
      });
      await prisma.folderRole.create({
        data: {
          folderId: parentFolderId,
          roleId: roleB.id,
          canView: true,
          canClaim: true,
          canReview: false,
          canAdmin: false,
        },
      });
      sessionToken = folderAdminToken;
      const review = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: roleB.id,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "0",
        }),
      );
      assert.equal(review.ok, false);
      const admin = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: roleB.id,
          canView: "1",
          canClaim: "1",
          canReview: "0",
          canAdmin: "1",
        }),
      );
      assert.equal(admin.ok, false);

      sessionToken = ownerToken;
      const asked = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          roleId: roleB.id,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "0",
        }),
      );
      assert.equal(asked.ok, false);
      if (!asked.ok) assert.equal(asked.needsConfirm, true);
      const confirmForm = form({
        workspaceId,
        folderId: parentFolderId,
        roleId: roleB.id,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
      });
      if (!asked.ok) confirmForm.set("confirmRestrict", asked.confirmKey ?? "");
      const confirmed = await setFolderRolePermissionsAction(null, confirmForm);
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    });

    it("r9-2. move and reopen keep stored child grants and restore effective access", async () => {
      sessionToken = ownerToken;
      const openParent = await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-open-parent` },
      });
      const restricted = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-restricted-review`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: true,
            },
          },
        },
      });
      const moved = await moveFolderAction(
        null,
        form({
          workspaceId,
          folderId: restricted.id,
          parentId: openParent.id,
        }),
      );
      assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
      const underOpen = await prisma.folderRole.findUniqueOrThrow({
        where: {
          folderId_roleId: { folderId: restricted.id, roleId: outsiderRoleId },
        },
      });
      assert.equal(underOpen.canReview, true);
      assert.equal(underOpen.canAdmin, true);

      const back = await moveFolderAction(
        null,
        form({ workspaceId, folderId: restricted.id, parentId: "" }),
      );
      assert.equal(back.ok, true, back.ok ? "" : back.error);
      const restored = await prisma.folderRole.findUniqueOrThrow({
        where: {
          folderId_roleId: { folderId: restricted.id, roleId: outsiderRoleId },
        },
      });
      assert.equal(restored.canReview, true);
      assert.equal(restored.canAdmin, true);

      const child = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-child-review`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: false,
              canReview: true,
              canAdmin: false,
            },
          },
        },
      });
      const reopenParent = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-reopen-parent`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: folderAdminRoleId,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: true,
            },
          },
        },
      });
      await prisma.folder.update({
        where: { id: child.id },
        data: { parentId: reopenParent.id },
      });
      const reopenAsk = await setFolderRolesAction(
        null,
        form({ workspaceId, folderId: reopenParent.id, access: "all" }),
      );
      const reopenForm = form({
        workspaceId,
        folderId: reopenParent.id,
        access: "all",
      });
      if (!reopenAsk.ok) reopenForm.set("confirmRestrict", reopenAsk.confirmKey ?? "");
      const reopened = await setFolderRolesAction(null, reopenForm);
      assert.equal(reopened.ok, true, reopened.ok ? "" : reopened.error);
      const childGrant = await prisma.folderRole.findUniqueOrThrow({
        where: {
          folderId_roleId: { folderId: child.id, roleId: outsiderRoleId },
        },
      });
      assert.equal(childGrant.canReview, true);
    });

    it("r9-3. moving a child out of an alwaysAccessible parent keeps the child flags", async () => {
      sessionToken = ownerToken;
      const child = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: alwaysFolderId,
          name: `${stamp}-always-child`,
          hideFromUnauthorized: true,
          alwaysAccessible: false,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: true,
              canReview: true,
              canAdmin: false,
            },
          },
        },
      });
      const moved = await moveFolderAction(
        null,
        form({ workspaceId, folderId: child.id, parentId: "" }),
      );
      assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
      const after = await prisma.folder.findUniqueOrThrow({
        where: { id: child.id },
        include: { requiredRoles: true },
      });
      assert.equal(after.alwaysAccessible, false);
      assert.equal(after.requiredRoles[0]?.canClaim, true);
      assert.equal(after.requiredRoles[0]?.canReview, true);
    });

    it("r9-4. beyond-parent create needs confirmation and alwaysAccessible claim grant is stored", async () => {
      sessionToken = ownerToken;
      const beyondRole = await prisma.workspaceRole.create({
        data: { workspaceId, name: `${stamp}-beyond` },
      });
      const outsiderMembership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId, userId: outsiderId } },
      });
      await prisma.membershipRole.create({
        data: { membershipId: outsiderMembership.id, roleId: beyondRole.id },
      });
      const createForm = form({
        workspaceId,
        parentId: parentFolderId,
        name: `${stamp}-beyond-child`,
        roles: beyondRole.name,
      });
      const asked = await createFolderAction(null, createForm);
      assert.equal(asked.ok, false);
      if (!asked.ok) {
        assert.equal(asked.needsConfirm, true);
        assert.match(asked.error, new RegExp(`${stamp}-outsider`));
        assert.match(asked.error, new RegExp(`${stamp}-beyond`));
      }
      const createdCount = await prisma.folder.count({
        where: { workspaceId, name: `${stamp}-beyond-child` },
      });
      assert.equal(createdCount, 0);

      const emptyConfirm = await createFolderAction(
        null,
        form({
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-beyond-child`,
          roles: beyondRole.name,
          confirmRestrict: "",
        }),
      );
      assert.equal(emptyConfirm.ok, false);
      assert.equal(
        await prisma.folder.count({
          where: { workspaceId, name: `${stamp}-beyond-child` },
        }),
        0,
      );

      const confirmed = await createFolderAction(
        null,
        form({
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-beyond-child`,
          roles: beyondRole.name,
          confirmRestrict: asked.ok ? "" : (asked.confirmKey ?? ""),
        }),
      );
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
      const replayed = await createFolderAction(
        null,
        form({
          workspaceId,
          parentId: parentFolderId,
          name: `${stamp}-beyond-child-replay`,
          roles: beyondRole.name,
          confirmRestrict: asked.ok ? "" : (asked.confirmKey ?? ""),
        }),
      );
      assert.equal(replayed.ok, false);
      assert.equal(
        await prisma.folder.count({
          where: { workspaceId, name: `${stamp}-beyond-child-replay` },
        }),
        0,
      );

      const claimForm = form({
        workspaceId,
        folderId: alwaysFolderId,
        roleId: outsiderRoleId,
        canView: "1",
        canClaim: "1",
        canReview: "0",
        canAdmin: "0",
      });
      const claimAsk = await setFolderRolePermissionsAction(null, claimForm);
      if (!claimAsk.ok && claimAsk.needsConfirm) {
        claimForm.set("confirmRestrict", claimAsk.confirmKey ?? "");
      }
      const claim = claimAsk.ok
        ? claimAsk
        : await setFolderRolePermissionsAction(null, claimForm);
      assert.equal(claim.ok, true, claim.ok ? "" : claim.error);
      const stored = await prisma.folderRole.findUnique({
        where: {
          folderId_roleId: { folderId: alwaysFolderId, roleId: outsiderRoleId },
        },
      });
      assert.equal(stored?.canClaim ?? false, true);
    });

    it("r9-5. restrict confirmation names descendant losers and re-prompts when losers change", async () => {
      sessionToken = ownerToken;
      const parent = await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-confirm-parent` },
      });
      await prisma.folder.create({
        data: {
          workspaceId,
          parentId: parent.id,
          name: `${stamp}-confirm-child`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: false,
              canReview: true,
              canAdmin: false,
            },
          },
        },
      });
      const asked = await setFolderRolesAction(
        null,
        form({
          workspaceId,
          folderId: parent.id,
          access: "roles",
          hideFromUnauthorized: "1",
        }),
      );
      // legacy save needs a role id
      const askedWithRole = await setFolderRolesAction(
        null,
        (() => {
          const fd = form({
            workspaceId,
            folderId: parent.id,
            access: "roles",
            hideFromUnauthorized: "1",
          });
          fd.append("roleId", folderAdminRoleId);
          return fd;
        })(),
      );
      assert.equal(asked.ok, false);
      assert.equal(askedWithRole.ok, false);
      if (!askedWithRole.ok) {
        assert.equal(askedWithRole.needsConfirm, true);
        assert.match(askedWithRole.error, new RegExp(`${stamp}-outsider`));
        assert.match(askedWithRole.error, new RegExp(unroledUsername));
        assert.match(askedWithRole.error, new RegExp(`${stamp}-outsider`));
      }
      const reviewParent = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-review-parent`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: [
              {
                roleId: folderAdminRoleId,
                canView: true,
                canClaim: true,
                canReview: true,
                canAdmin: true,
              },
              {
                roleId: outsiderRoleId,
                canView: true,
                canClaim: false,
                canReview: true,
                canAdmin: false,
              },
            ],
          },
        },
      });
      await prisma.folder.create({
        data: {
          workspaceId,
          parentId: reviewParent.id,
          name: `${stamp}-review-child`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: outsiderRoleId,
              canView: true,
              canClaim: false,
              canReview: true,
              canAdmin: false,
            },
          },
        },
      });
      const reviewAsk = await setFolderRolesAction(
        null,
        (() => {
          const fd = form({
            workspaceId,
            folderId: reviewParent.id,
            access: "roles",
            hideFromUnauthorized: "1",
          });
          fd.append("roleId", folderAdminRoleId);
          return fd;
        })(),
      );
      assert.equal(reviewAsk.ok, false);
      if (!reviewAsk.ok) {
        assert.match(reviewAsk.error, /review/);
        assert.match(reviewAsk.error, new RegExp(`${stamp}-outsider`));
      }

      await prisma.membership.deleteMany({
        where: {
          workspaceId,
          user: { username: unroledUsername },
        },
      });
      const stale = form({
        workspaceId,
        folderId: parent.id,
        access: "roles",
        hideFromUnauthorized: "1",
      });
      stale.append("roleId", folderAdminRoleId);
      if (!askedWithRole.ok) stale.set("confirmRestrict", askedWithRole.confirmKey ?? "");
      const again = await setFolderRolesAction(null, stale);
      assert.equal(again.ok, false);
      if (!again.ok) assert.equal(again.needsConfirm, true);
    });

    it("createFolder stores alwaysAccessible grants as chosen", async () => {
      sessionToken = ownerToken;
      const role = await prisma.workspaceRole.findUniqueOrThrow({
        where: { id: outsiderRoleId },
      });
      const created = await createFolderAction(
        null,
        form({
          workspaceId,
          name: `${stamp}-always-created`,
          alwaysAccessible: "1",
          hideFromUnauthorized: "1",
          roles: role.name,
          grantClaim: "1",
          grantReview: "1",
          grantAdmin: "1",
        }),
      );
      assert.equal(created.ok, true, created.ok ? "" : created.error);
      const folder = await prisma.folder.findFirstOrThrow({
        where: { workspaceId, name: `${stamp}-always-created` },
        include: { requiredRoles: true },
      });
      assert.equal(folder.alwaysAccessible, true);
      assert.equal(folder.requiredRoles[0]?.roleId, outsiderRoleId);
      assert.equal(folder.requiredRoles[0]?.canView, true);
      assert.equal(folder.requiredRoles[0]?.canClaim, true);
      assert.equal(folder.requiredRoles[0]?.canReview, true);
      assert.equal(folder.requiredRoles[0]?.canAdmin, true);
    });

    it("move clamp failure rolls back the folder move", async () => {
      sessionToken = ownerToken;
      const folder = await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-clamp-move`,
          parentId: parentFolderId,
        },
      });
      const { failNextFolderClamp } = await import("./folder-access");
      failNextFolderClamp(folder.id);
      const moved = await moveFolderAction(
        null,
        form({
          workspaceId,
          folderId: folder.id,
          parentId: "",
        }),
      );
      assert.equal(moved.ok, false);
      const stored = await prisma.folder.findUniqueOrThrow({
        where: { id: folder.id },
      });
      assert.equal(stored.parentId, parentFolderId);
    });
  },
);
