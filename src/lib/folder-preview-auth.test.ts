import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import {
  FOLDER_PREVIEW_COOKIE,
  parseFolderPreviewCookie,
  resolveFolderPreviewTarget,
  signFolderPreviewCookie,
} from "./folder-preview";
import { canAccessFolder, toFolderAccessRow } from "./folder-permissions";
import { canManagePeople } from "./permissions";

let sessionToken = "";
const cookieJar = new Map<string, string>();

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) => {
        if (name === "rowgon_session" && sessionToken) {
          return { value: sessionToken };
        }
        const value = cookieJar.get(name);
        return value ? { value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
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
const stamp = `r7p5-${Date.now()}`;

type SetFolderPreviewAction =
  typeof import("../app/actions/roles").setFolderPreviewAction;
type UpdateMemberRoleAction =
  typeof import("../app/actions/workspaces").updateMemberRoleAction;

let setFolderPreviewAction: SetFolderPreviewAction;
let updateMemberRoleAction: UpdateMemberRoleAction;

let workspaceId = "";
let hiddenFolderId = "";
let ownerId = "";
let ownerToken = "";
let adminId = "";
let adminToken = "";
let memberId = "";
let memberToken = "";
let adminMembershipId = "";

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

async function hiddenVisibleTo(userId: string, role: "OWNER" | "ADMIN" | "MEMBER") {
  const membership = await prisma.membership.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { customRoles: true },
  });
  const folder = await prisma.folder.findUniqueOrThrow({
    where: { id: hiddenFolderId },
    include: { requiredRoles: true },
  });
  const row = toFolderAccessRow({
    ...folder,
    requiredRoles: folder.requiredRoles,
  });
  return canAccessFolder(
    hiddenFolderId,
    new Map([[hiddenFolderId, row]]),
    new Set(membership.customRoles.map((item) => item.roleId)),
    { membershipRole: role },
  );
}

describe(
  "folder preview cookie authorization",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    before(async () => {
      ({ setFolderPreviewAction } = await import("../app/actions/roles"));
      ({ updateMemberRoleAction } = await import("../app/actions/workspaces"));

      const owner = await makeUser("owner");
      ownerId = owner.id;
      ownerToken = await makeSession(owner.id);
      const admin = await makeUser("admin");
      adminId = admin.id;
      adminToken = await makeSession(admin.id);
      const member = await makeUser("member");
      memberId = member.id;
      memberToken = await makeSession(member.id);

      const workspace = await prisma.workspace.create({
        data: { name: `${stamp}-ws`, ownerId: owner.id },
      });
      workspaceId = workspace.id;
      await prisma.membership.create({
        data: { workspaceId, userId: owner.id, role: "OWNER" },
      });
      const adminMembership = await prisma.membership.create({
        data: { workspaceId, userId: admin.id, role: "ADMIN" },
      });
      adminMembershipId = adminMembership.id;
      await prisma.membership.create({
        data: { workspaceId, userId: member.id, role: "MEMBER" },
      });
      hiddenFolderId = (
        await prisma.folder.create({
          data: {
            workspaceId,
            name: `${stamp}-hidden`,
            hideFromUnauthorized: true,
          },
        })
      ).id;
    });

    after(async () => {
      sessionToken = "";
      cookieJar.clear();
      if (workspaceId) {
        await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
      }
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("1. member forging preview-as-owner is rejected and hidden folders stay invisible", async () => {
      sessionToken = memberToken;
      cookieJar.clear();
      const forged = `${workspaceId}:${ownerId}`;
      cookieJar.set(FOLDER_PREVIEW_COOKIE, forged);
      const memberMembership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId, userId: memberId } },
      });
      const previewTarget = resolveFolderPreviewTarget({
        cookieValue: forged,
        workspaceId,
        sessionToken: memberToken,
        viewerCanManagePeople: canManagePeople(memberMembership.role),
      });
      assert.equal(previewTarget, null);
      assert.equal(
        parseFolderPreviewCookie(forged, workspaceId, memberToken),
        null,
      );
      assert.equal(await hiddenVisibleTo(memberId, "MEMBER"), false);

      cookieJar.clear();
      try {
        await setFolderPreviewAction(
          form({ workspaceId, memberUserId: ownerId }),
        );
        assert.fail("member preview should redirect away");
      } catch (error) {
        const digest =
          error && typeof error === "object" && "digest" in error
            ? String((error as { digest?: string }).digest ?? "")
            : "";
        assert.equal(digest.startsWith("NEXT_REDIRECT"), true);
        assert.match(digest, new RegExp(`/app/w/${workspaceId}`));
        assert.doesNotMatch(digest, /previewAs=/);
      }
      assert.equal(cookieJar.get(FOLDER_PREVIEW_COOKIE), undefined);
    });

    it("2. admin legitimate preview is accepted and stays read-only", async () => {
      sessionToken = adminToken;
      cookieJar.clear();
      try {
        await setFolderPreviewAction(
          form({ workspaceId, memberUserId: memberId }),
        );
        assert.fail("preview should redirect");
      } catch (error) {
        const digest =
          error && typeof error === "object" && "digest" in error
            ? String((error as { digest?: string }).digest ?? "")
            : "";
        assert.equal(digest.startsWith("NEXT_REDIRECT"), true);
        assert.match(digest, /previewAs=/);
      }
      const cookie = cookieJar.get(FOLDER_PREVIEW_COOKIE);
      assert.ok(cookie);
      assert.equal(
        parseFolderPreviewCookie(cookie, workspaceId, adminToken),
        memberId,
      );
      const adminMembership = await prisma.membership.findUniqueOrThrow({
        where: { id: adminMembershipId },
      });
      const previewTarget = resolveFolderPreviewTarget({
        cookieValue: cookie,
        workspaceId,
        sessionToken: adminToken,
        viewerCanManagePeople: canManagePeople(adminMembership.role),
      });
      assert.equal(previewTarget, memberId);
      assert.equal(await hiddenVisibleTo(adminId, "ADMIN"), true);
      assert.equal(await hiddenVisibleTo(memberId, "MEMBER"), false);
    });

    it("3. admin demoted after cookie set loses preview", async () => {
      sessionToken = adminToken;
      cookieJar.clear();
      try {
        await setFolderPreviewAction(
          form({ workspaceId, memberUserId: memberId }),
        );
      } catch (error) {
        const digest =
          error && typeof error === "object" && "digest" in error
            ? String((error as { digest?: string }).digest ?? "")
            : "";
        assert.equal(digest.startsWith("NEXT_REDIRECT"), true);
      }
      const cookie = cookieJar.get(FOLDER_PREVIEW_COOKIE);
      assert.ok(cookie);

      sessionToken = ownerToken;
      const demoted = await updateMemberRoleAction(
        null,
        form({ workspaceId, memberUserId: adminId, role: "EDITOR" }),
      );
      assert.equal(demoted.ok, true, demoted.ok ? "" : demoted.error);

      const after = await prisma.membership.findUniqueOrThrow({
        where: { id: adminMembershipId },
      });
      assert.equal(after.role, "EDITOR");
      const previewTarget = resolveFolderPreviewTarget({
        cookieValue: cookie,
        workspaceId,
        sessionToken: adminToken,
        viewerCanManagePeople: canManagePeople(after.role),
      });
      assert.equal(previewTarget, null);

      sessionToken = ownerToken;
      await updateMemberRoleAction(
        null,
        form({ workspaceId, memberUserId: adminId, role: "ADMIN" }),
      );
    });

    it("4. tampered workspaceId or userId is rejected", async () => {
      const signed = signFolderPreviewCookie(workspaceId, memberId, adminToken);
      const tamperedWorkspace = signed.replace(workspaceId, `${workspaceId}x`);
      const tamperedUser = signed.replace(memberId, ownerId);
      assert.equal(
        parseFolderPreviewCookie(tamperedWorkspace, workspaceId, adminToken),
        null,
      );
      assert.equal(
        parseFolderPreviewCookie(tamperedUser, workspaceId, adminToken),
        null,
      );
      assert.equal(
        resolveFolderPreviewTarget({
          cookieValue: tamperedUser,
          workspaceId,
          sessionToken: adminToken,
          viewerCanManagePeople: true,
        }),
        null,
      );
    });
  },
);
