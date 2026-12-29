import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";
import {
  folderIsOpen,
  planFolderGrantWrite,
  planMatrixGrantChange,
  restrictedZeroRolesSaveError,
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
      throw new Error(`REDIRECT:${url}`);
    },
  },
});

import { prisma } from "./db";

const skipDb = !canSeedTestDatabase();

type SetFolderRolePermissionsAction =
  typeof import("../app/actions/roles").setFolderRolePermissionsAction;
type SetFolderRolesAction =
  typeof import("../app/actions/roles").setFolderRolesAction;

let setFolderRolePermissionsAction: SetFolderRolePermissionsAction;
let setFolderRolesAction: SetFolderRolesAction;

const stamp = `r4p2-${Date.now()}`;

let workspaceId = "";
let ownerToken = "";
let roleA = "";
let roleB = "";
let roleC = "";
let openFolderId = "";
let cancelFolderId = "";
let confirmFolderId = "";
let restrictedFolderId = "";
let zeroRoleFolderId = "";
let subsetOpenFolderId = "";
let atomicFolderId = "";
let hideAllFolderId = "";
let unroledFolderId = "";
let reopenFolderId = "";
let unroledUsername = "";

function form(entries: Record<string, string>, roleIds: string[] = []) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  for (const roleId of roleIds) fd.append("roleId", roleId);
  return fd;
}

async function folderState(folderId: string) {
  const folder = await prisma.folder.findUniqueOrThrow({
    where: { id: folderId },
    include: { requiredRoles: true },
  });
  return folder;
}

describe("roles matrix open-folder grants", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  before(async () => {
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

    const owner = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    ownerToken = randomSessionToken();
    await prisma.session.create({
      data: {
        token: ownerToken,
        userId: owner.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    sessionToken = ownerToken;

    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId: owner.id },
    });
    workspaceId = workspace.id;
    await prisma.membership.create({
      data: { workspaceId, userId: owner.id, role: "OWNER" },
    });

    roleA = (
      await prisma.workspaceRole.create({
        data: { workspaceId, name: "Role A" },
      })
    ).id;
    roleB = (
      await prisma.workspaceRole.create({
        data: { workspaceId, name: "Role B" },
      })
    ).id;
    roleC = (
      await prisma.workspaceRole.create({
        data: { workspaceId, name: "Role C" },
      })
    ).id;

    openFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-open` },
      })
    ).id;
    cancelFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-cancel` },
      })
    ).id;
    confirmFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-confirm` },
      })
    ).id;
    restrictedFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-restricted`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: roleA,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      })
    ).id;
    zeroRoleFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-zero`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: roleA,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      })
    ).id;
    subsetOpenFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-subset` },
      })
    ).id;
    atomicFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-atomic`,
          alwaysVisible: false,
          alwaysAccessible: false,
        },
      })
    ).id;
    hideAllFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-hide-all`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: roleA,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      })
    ).id;
    unroledFolderId = (
      await prisma.folder.create({
        data: { workspaceId, name: `${stamp}-unroled` },
      })
    ).id;
    reopenFolderId = (
      await prisma.folder.create({
        data: {
          workspaceId,
          name: `${stamp}-reopen`,
          hideFromUnauthorized: true,
          requiredRoles: {
            create: [
              {
                roleId: roleA,
                canView: true,
                canClaim: true,
                canReview: true,
                canAdmin: false,
              },
              {
                roleId: roleB,
                canView: true,
                canClaim: true,
                canReview: false,
                canAdmin: false,
              },
              {
                roleId: roleC,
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
    unroledUsername = `${stamp}-norole`;
    const unroled = await prisma.user.create({
      data: { username: unroledUsername, passwordHash: "test-hash" },
    });
    await prisma.membership.create({
      data: { workspaceId, userId: unroled.id, role: "MEMBER" },
    });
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

  it("1. open folder toggle Review on Role A keeps B and C at view+claim", async () => {
    sessionToken = ownerToken;
    const pending = form({
      workspaceId,
      folderId: openFolderId,
      roleId: roleA,
      canView: "1",
      canClaim: "1",
      canReview: "1",
      canAdmin: "0",
    });
    const asked = await setFolderRolePermissionsAction(null, pending);
    assert.equal(asked.ok, false);
    if (!asked.ok) pending.set("confirmRestrict", asked.confirmKey ?? "");
    const result = await setFolderRolePermissionsAction(null, pending);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const folder = await folderState(openFolderId);
    const byRole = new Map(folder.requiredRoles.map((row) => [row.roleId, row]));
    assert.equal(byRole.get(roleA)?.canView, true);
    assert.equal(byRole.get(roleA)?.canClaim, true);
    assert.equal(byRole.get(roleA)?.canReview, true);
    assert.equal(byRole.get(roleB)?.canView, true);
    assert.equal(byRole.get(roleB)?.canClaim, true);
    assert.equal(byRole.get(roleB)?.canReview, false);
    assert.equal(byRole.get(roleC)?.canView, true);
    assert.equal(byRole.get(roleC)?.canClaim, true);
    assert.equal(byRole.get(roleC)?.canReview, false);
  });

  it("2. open folder remove view from Role B, cancel confirmation, stays open", async () => {
    sessionToken = ownerToken;
    const planned = planMatrixGrantChange({
      roleIds: [roleA, roleB, roleC],
      existingGrants: new Map(),
      folderOpen: true,
      roleId: roleB,
      next: {
        canView: false,
        canClaim: false,
        canReview: false,
        canAdmin: false,
      },
    });
    assert.deepEqual(planned.losingRoleIds, [roleB]);

    const cancelled = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: cancelFolderId,
        roleId: roleB,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
      }),
    );
    assert.equal(cancelled.ok, false);
    const folder = await folderState(cancelFolderId);
    assert.equal(folder.requiredRoles.length, 0);
    assert.equal(folder.hideFromUnauthorized, false);
    assert.equal(
      folderIsOpen({
        grants: [],
        requiredRoleIds: [],
        hideFromUnauthorized: folder.hideFromUnauthorized,
      }),
      true,
    );
  });

  it("3. open folder remove view from Role B, confirm, leaves A and C at view+claim", async () => {
    sessionToken = ownerToken;
    const pending = form({
      workspaceId,
      folderId: confirmFolderId,
      roleId: roleB,
      canView: "0",
      canClaim: "0",
      canReview: "0",
      canAdmin: "0",
    });
    const asked = await setFolderRolePermissionsAction(null, pending);
    assert.equal(asked.ok, false);
    if (!asked.ok) pending.set("confirmRestrict", asked.confirmKey ?? "");
    const result = await setFolderRolePermissionsAction(null, pending);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const folder = await folderState(confirmFolderId);
    const byRole = new Map(folder.requiredRoles.map((row) => [row.roleId, row]));
    assert.equal(byRole.get(roleB)?.canView ?? false, false);
    assert.equal(byRole.get(roleA)?.canView, true);
    assert.equal(byRole.get(roleA)?.canClaim, true);
    assert.equal(byRole.get(roleC)?.canView, true);
    assert.equal(byRole.get(roleC)?.canClaim, true);
  });

  it("4. restricted folder revoke last grant stays restricted", async () => {
    sessionToken = ownerToken;
    const pending = form({
      workspaceId,
      folderId: restrictedFolderId,
      roleId: roleA,
      canView: "0",
      canClaim: "0",
      canReview: "0",
      canAdmin: "0",
    });
    const asked = await setFolderRolePermissionsAction(null, pending);
    if (!asked.ok && asked.needsConfirm) {
      pending.set("confirmRestrict", asked.confirmKey ?? "");
    }
    const result = asked.ok
      ? asked
      : await setFolderRolePermissionsAction(null, pending);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const folder = await folderState(restrictedFolderId);
    assert.equal(folder.requiredRoles.length, 0);
    assert.equal(folder.hideFromUnauthorized, true);
    assert.equal(
      folderIsOpen({
        grants: [],
        requiredRoleIds: [],
        hideFromUnauthorized: true,
      }),
      false,
    );
    const plan = planFolderGrantWrite({ grants: new Map(), allOpen: false });
    assert.equal(plan.open, false);
    assert.equal(plan.hideFromUnauthorized, true);
  });

  it("5. restricted folder with zero roles is blocked and writes nothing", async () => {
    sessionToken = ownerToken;
    assert.equal(
      restrictedZeroRolesSaveError("roles", []),
      "Select at least one role, or open this folder to everyone.",
    );
    const before = await folderState(zeroRoleFolderId);
    const result = await setFolderRolesAction(
      null,
      form({
        workspaceId,
        folderId: zeroRoleFolderId,
        access: "roles",
        hideFromUnauthorized: "1",
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /at least one role/i);
    }
    const after = await folderState(zeroRoleFolderId);
    assert.equal(after.requiredRoles.length, before.requiredRoles.length);
    assert.equal(after.hideFromUnauthorized, before.hideFromUnauthorized);
    assert.equal(after.requiredRoles[0]?.roleId, roleA);
  });

  it("r5-1. legacy subset roleIds on an open folder restricts after confirmation; cancel writes nothing", async () => {
    sessionToken = ownerToken;
    const cancelled = await setFolderRolesAction(
      null,
      form(
        {
          workspaceId,
          folderId: subsetOpenFolderId,
          access: "roles",
          hideFromUnauthorized: "0",
        },
        [roleA],
      ),
    );
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) {
      assert.match(cancelled.error, /Role B/);
      assert.match(cancelled.error, /Role C/);
      assert.match(cancelled.error, new RegExp(unroledUsername));
    }
    const before = await folderState(subsetOpenFolderId);
    assert.equal(before.requiredRoles.length, 0);
    assert.equal(before.hideFromUnauthorized, false);

    const confirmForm = form(
      {
        workspaceId,
        folderId: subsetOpenFolderId,
        access: "roles",
        hideFromUnauthorized: "0",
      },
      [roleA],
    );
    if (!cancelled.ok) confirmForm.set("confirmRestrict", cancelled.confirmKey ?? "");
    const confirmed = await setFolderRolesAction(null, confirmForm);
    assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    const folder = await folderState(subsetOpenFolderId);
    assert.equal(folder.hideFromUnauthorized, true);
    assert.equal(folder.requiredRoles.length, 1);
    assert.equal(folder.requiredRoles[0]?.roleId, roleA);
    assert.equal(folder.requiredRoles[0]?.canView, true);
    assert.equal(folder.requiredRoles[0]?.canClaim, true);
  });

  it("r6-atomic. failed grant write leaves grants and flags unchanged", async () => {
    sessionToken = ownerToken;
    const before = await folderState(atomicFolderId);
    const originalTransaction = prisma.$transaction.bind(prisma);
    prisma.$transaction = (async () => {
      throw new Error("forced grant write failure");
    }) as typeof prisma.$transaction;
    try {
      const atomicForm = form(
        {
          workspaceId,
          folderId: atomicFolderId,
          access: "roles",
          hideFromUnauthorized: "1",
          alwaysVisible: "1",
          alwaysAccessible: "1",
        },
        [roleA],
      );
      const atomicAsk = await setFolderRolesAction(null, atomicForm);
      if (!atomicAsk.ok && atomicAsk.needsConfirm) {
        atomicForm.set("confirmRestrict", atomicAsk.confirmKey ?? "");
      }
      const failed = await setFolderRolesAction(null, atomicForm);
      assert.equal(failed.ok, false);
      if (!failed.ok) assert.match(failed.error, /forced grant write failure/);
    } finally {
      prisma.$transaction = originalTransaction;
    }
    const after = await folderState(atomicFolderId);
    assert.equal(after.requiredRoles.length, before.requiredRoles.length);
    assert.equal(after.hideFromUnauthorized, before.hideFromUnauthorized);
    assert.equal(after.alwaysVisible, before.alwaysVisible);
    assert.equal(after.alwaysAccessible, before.alwaysAccessible);
  });

  it("r5-2. access=all with empty grants and hide is blocked and writes nothing", async () => {
    sessionToken = ownerToken;
    const before = await folderState(hideAllFolderId);
    const result = await setFolderRolesAction(
      null,
      form({
        workspaceId,
        folderId: hideAllFolderId,
        access: "all",
        hideFromUnauthorized: "1",
      }),
    );
    assert.equal(result.ok, false);
    const after = await folderState(hideAllFolderId);
    assert.equal(after.requiredRoles.length, before.requiredRoles.length);
    assert.equal(after.hideFromUnauthorized, before.hideFromUnauthorized);
    assert.equal(after.requiredRoles[0]?.roleId, roleA);
  });

  it("r5-3. first grant write names members with no custom role; cancel writes nothing", async () => {
    sessionToken = ownerToken;
    const cancelled = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: unroledFolderId,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
      }),
    );
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) {
      assert.match(cancelled.error, new RegExp(unroledUsername));
    }
    const folder = await folderState(unroledFolderId);
    assert.equal(folder.requiredRoles.length, 0);
    assert.equal(folder.hideFromUnauthorized, false);
  });

  it("r5-4. auto-reopen requires confirmation; cancel leaves the folder restricted", async () => {
    sessionToken = ownerToken;
    const cancelled = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: reopenFolderId,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "0",
        canAdmin: "0",
      }),
    );
    assert.equal(cancelled.ok, false);
    const folder = await folderState(reopenFolderId);
    assert.equal(folder.hideFromUnauthorized, true);
    assert.equal(folder.requiredRoles.length, 3);
    assert.equal(
      folder.requiredRoles.find((row) => row.roleId === roleA)?.canReview,
      true,
    );
  });

  it("legacy save and alwaysAccessible flip preserve claim and review grants", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-legacy`,
        hideFromUnauthorized: true,
        alwaysAccessible: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });

    async function saveLegacy(alwaysAccessible: "0" | "1") {
      const fd = form(
        {
          workspaceId,
          folderId: folder.id,
          access: "roles",
          hideFromUnauthorized: "1",
          alwaysAccessible,
        },
        [roleA],
      );
      const first = await setFolderRolesAction(null, fd);
      if (!first.ok && first.needsConfirm) {
        fd.set("confirmRestrict", first.confirmKey ?? "");
        return setFolderRolesAction(null, fd);
      }
      return first;
    }

    const saved = await saveLegacy("1");
    assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
    let stored = await folderState(folder.id);
    assert.equal(stored.alwaysAccessible, true);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
    assert.equal(stored.requiredRoles[0]?.canReview, true);

    const flippedOff = await saveLegacy("0");
    assert.equal(flippedOff.ok, true, flippedOff.ok ? "" : flippedOff.error);
    stored = await folderState(folder.id);
    assert.equal(stored.alwaysAccessible, false);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
    assert.equal(stored.requiredRoles[0]?.canReview, true);

    const flippedOn = await saveLegacy("1");
    assert.equal(flippedOn.ok, true, flippedOn.ok ? "" : flippedOn.error);
    stored = await folderState(folder.id);
    assert.equal(stored.alwaysAccessible, true);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
    assert.equal(stored.requiredRoles[0]?.canReview, true);
  });

  it("matrix save under a restricted parent keeps the local child grant", async () => {
    sessionToken = ownerToken;
    const parent = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-parent-cap`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: false,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const child = await prisma.folder.create({
      data: {
        workspaceId,
        parentId: parent.id,
        name: `${stamp}-child-local`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const saved = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: child.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
      }),
    );
    if (!saved.ok && saved.needsConfirm) {
      const confirm = form({
        workspaceId,
        folderId: child.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
      });
      confirm.set("confirmRestrict", saved.confirmKey ?? "");
      const confirmed = await setFolderRolePermissionsAction(null, confirm);
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
    }
    const stored = await folderState(child.id);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
    assert.equal(stored.requiredRoles[0]?.canReview, true);
  });

  it("concurrent matrix saves keep both role grants", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-concurrent-matrix`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: roleA,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
            {
              roleId: roleB,
              canView: true,
              canClaim: false,
              canReview: false,
              canAdmin: false,
            },
          ],
        },
      },
    });
    async function saveRole(
      roleId: string,
      flags: Record<string, string>,
    ) {
      const fd = form({
        workspaceId,
        folderId: folder.id,
        roleId,
        ...flags,
      });
      let result = await setFolderRolePermissionsAction(null, fd);
      if (!result.ok && result.needsConfirm) {
        fd.set("confirmRestrict", result.confirmKey ?? "");
        result = await setFolderRolePermissionsAction(null, fd);
      }
      if (!result.ok && /changed|confirmation is no longer valid/i.test(result.error ?? "")) {
        const fresh = await prisma.folder.findUniqueOrThrow({
          where: { id: folder.id },
        });
        fd.set("expectedUpdatedAt", fresh.updatedAt.toISOString());
        result = await setFolderRolePermissionsAction(null, fd);
        if (!result.ok && result.needsConfirm) {
          fd.set("confirmRestrict", result.confirmKey ?? "");
          result = await setFolderRolePermissionsAction(null, fd);
        }
      }
      return result;
    }
    const [first, second] = await Promise.all([
      saveRole(roleA, {
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
      }),
      saveRole(roleB, {
        canView: "1",
        canClaim: "1",
        canReview: "0",
        canAdmin: "0",
      }),
    ]);
    assert.equal(first.ok, true, first.ok ? "" : first.error);
    assert.equal(second.ok, true, second.ok ? "" : second.error);
    const stored = await folderState(folder.id);
    assert.equal(
      stored.requiredRoles.find((row) => row.roleId === roleA)?.canReview,
      true,
    );
    assert.equal(
      stored.requiredRoles.find((row) => row.roleId === roleB)?.canClaim,
      true,
    );
  });

  it("all-zero matrix form cannot wipe grants without confirm naming losers", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-zero-wipe`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const wiped = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
      }),
    );
    assert.equal(wiped.ok, false);
    if (!wiped.ok) {
      assert.equal(wiped.needsConfirm, true);
      assert.match(wiped.error, /Role A/);
    }
    const stored = await folderState(folder.id);
    assert.equal(stored.requiredRoles.length, 1);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
  });

  it("legacy alwaysAccessible plus access=all plus flag-off does not open claim without confirm", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-always-all-off`,
        hideFromUnauthorized: false,
        alwaysAccessible: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const flipped = await setFolderRolesAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        access: "all",
        hideFromUnauthorized: "0",
        alwaysAccessible: "0",
      }),
    );
    assert.equal(flipped.ok, false);
    if (!flipped.ok) assert.equal(flipped.needsConfirm, true);
    const stored = await folderState(folder.id);
    assert.equal(stored.alwaysAccessible, true);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);
  });

  it("accepts a confirm token only once", async () => {
    const { consumeFolderGrantConfirm } = await import("./folder-grant-confirm");
    const token = `${Date.now() + 60_000}.0.${stamp}.once`;
    assert.equal(await consumeFolderGrantConfirm(token), true);
    assert.equal(await consumeFolderGrantConfirm(token), false);
  });

  it("refuses a stale save that needs no confirmation", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-stale-add`,
        hideFromUnauthorized: true,
        requiredRoles: { create: { roleId: roleA, canView: true, canClaim: false } },
      },
    });
    const expectedUpdatedAt = folder.updatedAt.toISOString();
    await prisma.folder.update({
      where: { id: folder.id },
      data: { updatedAt: new Date(folder.updatedAt.getTime() + 1000) },
    });
    // Only adds a permission, so nothing but the stamp can refuse it.
    const result = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "0",
        canAdmin: "0",
        expectedUpdatedAt,
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /This folder changed/);
    const stored = await folderState(folder.id);
    assert.equal(stored.requiredRoles[0]?.canClaim, false);
  });

  it("keeps the old grants when a later write in the same save fails", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-mid-write`,
        hideFromUnauthorized: true,
        requiredRoles: { create: { roleId: roleA, canView: true, canClaim: false } },
      },
    });
    const original = prisma.$transaction.bind(prisma);
    let reached = false;
    // Real transaction; only the folder update after the grant rows fails.
    prisma.$transaction = ((run: (tx: object) => Promise<unknown>) =>
      original((tx) =>
        run(
          new Proxy(tx, {
            get(target, key) {
              if (key !== "folder") return Reflect.get(target, key);
              return new Proxy(target.folder, {
                get(model, method) {
                  if (method !== "update") return Reflect.get(model, method);
                  return async () => {
                    reached = true;
                    throw new Error("forced mid-write failure");
                  };
                },
              });
            },
          }),
        ),
      )) as typeof prisma.$transaction;
    try {
      const result = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: folder.id,
          roleId: roleA,
          canView: "1",
          canClaim: "1",
          canReview: "0",
          canAdmin: "0",
          expectedUpdatedAt: folder.updatedAt.toISOString(),
        }),
      );
      assert.equal(result.ok, false);
    } finally {
      prisma.$transaction = original;
    }
    assert.equal(reached, true);
    const stored = await folderState(folder.id);
    assert.equal(stored.requiredRoles.length, 1);
    assert.equal(stored.requiredRoles[0]?.canClaim, false);
  });

  it("rejects a forged or replayed confirm token", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-forge-confirm`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        },
      },
    });
    const asked = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
      }),
    );
    assert.equal(asked.ok, false);
    if (!asked.ok) assert.equal(asked.needsConfirm, true);
    const forged = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
        confirmRestrict: "deadbeef",
      }),
    );
    assert.equal(forged.ok, false);
    const stored = await folderState(folder.id);
    assert.equal(stored.requiredRoles[0]?.canClaim, true);

    const confirmed = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
        confirmRestrict: asked.ok ? "" : (asked.confirmKey ?? ""),
      }),
    );
    assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    const replayed = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "0",
        canClaim: "0",
        canReview: "0",
        canAdmin: "0",
        confirmRestrict: asked.ok ? "" : (asked.confirmKey ?? ""),
      }),
    );
    assert.equal(replayed.ok, false);
  });

  it("concurrent matrix saves do not lose a grant", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-lost-update`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: [
            {
              roleId: roleA,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
            {
              roleId: roleB,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          ],
        },
      },
    });
    const stampAt = folder.updatedAt.toISOString();
    const first = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
        expectedUpdatedAt: stampAt,
      }),
    );
    if (!first.ok && first.needsConfirm) {
      const confirmed = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: folder.id,
          roleId: roleA,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "0",
          expectedUpdatedAt: stampAt,
          confirmRestrict: first.confirmKey ?? "",
        }),
      );
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(first.ok, true, first.ok ? "" : first.error);
    }
    const stale = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleB,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
        expectedUpdatedAt: stampAt,
      }),
    );
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      const fresh = await prisma.folder.findUniqueOrThrow({
        where: { id: folder.id },
      });
      const retry = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: folder.id,
          roleId: roleB,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "0",
          expectedUpdatedAt: fresh.updatedAt.toISOString(),
        }),
      );
      if (!retry.ok && retry.needsConfirm) {
        const confirmed = await setFolderRolePermissionsAction(
          null,
          form({
            workspaceId,
            folderId: folder.id,
            roleId: roleB,
            canView: "1",
            canClaim: "1",
            canReview: "1",
            canAdmin: "0",
            expectedUpdatedAt: fresh.updatedAt.toISOString(),
            confirmRestrict: retry.confirmKey ?? "",
          }),
        );
        assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
      } else {
        assert.equal(retry.ok, true, retry.ok ? "" : retry.error);
      }
    }
    const stored = await folderState(folder.id);
    assert.equal(
      stored.requiredRoles.find((row) => row.roleId === roleA)?.canReview,
      true,
    );
    assert.equal(
      stored.requiredRoles.find((row) => row.roleId === roleB)?.canReview,
      true,
    );
  });

  it("legacy hide toggle persists on an already restricted folder", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-legacy-hide`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const shown = await setFolderRolesAction(
      null,
      form(
        {
          workspaceId,
          folderId: folder.id,
          access: "roles",
          hideFromUnauthorized: "0",
        },
        [roleA],
      ),
    );
    if (!shown.ok && shown.needsConfirm) {
      const confirmed = await setFolderRolesAction(
        null,
        form(
          {
            workspaceId,
            folderId: folder.id,
            access: "roles",
            hideFromUnauthorized: "0",
            confirmRestrict: shown.confirmKey ?? "",
          },
          [roleA],
        ),
      );
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(shown.ok, true, shown.ok ? "" : shown.error);
    }
    const stored = await folderState(folder.id);
    assert.equal(stored.hideFromUnauthorized, false);

    const hidden = await setFolderRolesAction(
      null,
      form(
        {
          workspaceId,
          folderId: folder.id,
          access: "roles",
          hideFromUnauthorized: "1",
        },
        [roleA],
      ),
    );
    if (!hidden.ok && hidden.needsConfirm) {
      const confirmed = await setFolderRolesAction(
        null,
        form(
          {
            workspaceId,
            folderId: folder.id,
            access: "roles",
            hideFromUnauthorized: "1",
            confirmRestrict: hidden.confirmKey ?? "",
          },
          [roleA],
        ),
      );
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(hidden.ok, true, hidden.ok ? "" : hidden.error);
    }
    const hiddenStored = await folderState(folder.id);
    assert.equal(hiddenStored.hideFromUnauthorized, true);
  });

  it("rejects a stale matrix save and an omitted expectedUpdatedAt", async () => {
    sessionToken = ownerToken;
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `${stamp}-stale-matrix`,
        hideFromUnauthorized: true,
        requiredRoles: {
          create: {
            roleId: roleA,
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        },
      },
    });
    const staleStamp = folder.updatedAt.toISOString();
    const first = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "1",
        canAdmin: "0",
        expectedUpdatedAt: staleStamp,
      }),
    );
    if (!first.ok && first.needsConfirm) {
      const confirmed = await setFolderRolePermissionsAction(
        null,
        form({
          workspaceId,
          folderId: folder.id,
          roleId: roleA,
          canView: "1",
          canClaim: "1",
          canReview: "1",
          canAdmin: "0",
          expectedUpdatedAt: staleStamp,
          confirmRestrict: first.confirmKey ?? "",
        }),
      );
      assert.equal(confirmed.ok, true, confirmed.ok ? "" : confirmed.error);
    } else {
      assert.equal(first.ok, true, first.ok ? "" : first.error);
    }
    const stale = await setFolderRolePermissionsAction(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "1",
        canClaim: "0",
        canReview: "1",
        canAdmin: "0",
        expectedUpdatedAt: staleStamp,
      }),
    );
    assert.equal(stale.ok, false);
    const stored = await folderState(folder.id);
    assert.equal(
      stored.requiredRoles.find((row) => row.roleId === roleA)?.canClaim,
      true,
    );

    const { setFolderRolePermissionsAction: rawPerms } = await import(
      "../app/actions/roles"
    );
    const omitted = await rawPerms(
      null,
      form({
        workspaceId,
        folderId: folder.id,
        roleId: roleA,
        canView: "1",
        canClaim: "1",
        canReview: "0",
        canAdmin: "0",
      }),
    );
    assert.equal(omitted.ok, false);
  });
});
