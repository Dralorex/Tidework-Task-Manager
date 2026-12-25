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
type SetFolderRolePermissionsAction =
  typeof import("../app/actions/roles").setFolderRolePermissionsAction;
type SetFolderRolesAction =
  typeof import("../app/actions/roles").setFolderRolesAction;

let createFolderAction: CreateFolderAction;
let setFolderRolePermissionsAction: SetFolderRolePermissionsAction;
let setFolderRolesAction: SetFolderRolesAction;

let workspaceId = "";
let parentFolderId = "";
let alwaysFolderId = "";
let ownerToken = "";
let folderAdminToken = "";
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
      ({ createFolderAction } = await import("../app/actions/tasks"));
      ({ setFolderRolePermissionsAction, setFolderRolesAction } = await import(
        "../app/actions/roles"
      ));

      const owner = await makeUser("owner");
      ownerToken = await makeSession(owner.id);
      const folderAdmin = await makeUser("folder-admin");
      folderAdminToken = await makeSession(folderAdmin.id);
      const outsider = await makeUser("outsider");
      outsiderId = outsider.id;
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
      const confirmed = await setFolderRolesAction(
        null,
        form({
          workspaceId,
          folderId: parentFolderId,
          access: "all",
          confirmRestrict: "1",
        }),
      );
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
  },
);
