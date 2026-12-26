import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  accessibleFolderIds,
  buildFolderVisibility,
  canAccessFolder,
  canEditTask,
  canFolderPermission,
  folderBelongsToWorkspace,
  folderIsOpen,
  localGrantForRole,
  managerFolderPayload,
  planFolderGrantWrite,
  toFolderAccessRow,
  type FolderAccessRow,
} from "./folder-permissions";
import { computeFolderTaskCounts } from "./folder-counts";
import { searchTaskRelevance } from "./task-search";

function read(path: string) {
  return readFileSync(path, "utf8");
}

function folder(
  partial: Partial<FolderAccessRow> & Pick<FolderAccessRow, "id" | "name">,
): FolderAccessRow {
  return toFolderAccessRow({
    id: partial.id,
    parentId: partial.parentId ?? null,
    name: partial.name,
    hideFromUnauthorized: partial.hideFromUnauthorized ?? false,
    alwaysVisible: partial.alwaysVisible ?? false,
    alwaysAccessible: partial.alwaysAccessible ?? false,
    requiredRoles: (partial.grants ?? []).map((grant) => ({
      ...grant,
      role: { hideFolders: false },
    })),
  });
}

const designer = "role-designer";
const folders: FolderAccessRow[] = [
  folder({ id: "open", name: "Open" }),
  folder({
    id: "secret",
    name: "Secret",
    grants: [
      {
        roleId: designer,
        canView: false,
        canClaim: false,
        canReview: false,
        canAdmin: false,
      },
    ],
  }),
  folder({
    id: "secret-child",
    name: "Secret child",
    parentId: "secret",
  }),
  folder({
    id: "design",
    name: "Design",
    grants: [
      {
        roleId: designer,
        canView: true,
        canClaim: true,
        canReview: false,
        canAdmin: false,
      },
    ],
  }),
];

describe("folder role permissions", () => {
  const memberRoles = new Set([designer]);
  const byId = new Map(folders.map((row) => [row.id, row]));

  it("hides a folder and its tasks when the member has no view", () => {
    assert.equal(
      canAccessFolder("secret", byId, memberRoles, { membershipRole: "MEMBER" }),
      false,
    );
    assert.equal(
      canAccessFolder("secret-child", byId, memberRoles, {
        membershipRole: "MEMBER",
      }),
      false,
    );

    const visible = buildFolderVisibility(folders, memberRoles, {
      membershipRole: "MEMBER",
    });
    assert.deepEqual(
      visible.map((row) => row.id).sort(),
      ["design", "open"],
    );

    const accessible = accessibleFolderIds(folders, memberRoles, {
      membershipRole: "MEMBER",
    });
    assert.equal(accessible.has("secret"), false);
    assert.equal(accessible.has("secret-child"), false);
    assert.equal(accessible.has("design"), true);

    const counts = new Map([
      ["open", 1],
      ["secret", 4],
      ["secret-child", 2],
      ["design", 3],
    ]);
    const countable = folders.filter((folder) => accessible.has(folder.id));
    const rolled = computeFolderTaskCounts(countable, counts);
    assert.equal(accessible.has("secret"), false);
    assert.equal(rolled.get("open"), 1);
    assert.equal(rolled.get("design"), 3);

    assert.equal(accessible.has("secret"), false);
    assert.equal(
      searchTaskRelevance("payroll", {
        name: "Payroll close",
        description: "",
        folder: { name: "Secret" },
        tags: [],
      }) > 0 && accessible.has("secret"),
      false,
    );
    assert.equal(
      searchTaskRelevance("mockup", {
        name: "Homepage mockup",
        description: "",
        folder: { name: "Design" },
        tags: [],
      }) > 0 && accessible.has("design"),
      true,
    );
  });

  it("keeps a folder closed after the sole grant is revoked", () => {
    const plan = planFolderGrantWrite({
      grants: new Map(),
      allOpen: false,
    });
    assert.equal(plan.open, false);
    assert.equal(plan.hideFromUnauthorized, true);
    assert.equal(plan.grants.length, 0);

    const restricted = folder({
      id: "revoked",
      name: "Revoked",
      hideFromUnauthorized: true,
      grants: [],
    });
    assert.equal(folderIsOpen(restricted), false);
    const restrictedById = new Map([[restricted.id, restricted]]);
    assert.equal(
      canAccessFolder("revoked", restrictedById, memberRoles, {
        membershipRole: "MEMBER",
      }),
      false,
    );
    assert.equal(
      canAccessFolder("revoked", restrictedById, new Set(), {
        membershipRole: "MEMBER",
      }),
      false,
    );

    const reopen = planFolderGrantWrite({
      grants: new Map([
        [
          "role-a",
          {
            canView: true,
            canClaim: true,
            canReview: false,
            canAdmin: false,
          },
        ],
      ]),
      allOpen: true,
    });
    assert.equal(reopen.open, true);
    assert.equal(reopen.hideFromUnauthorized, false);
    assert.equal(reopen.grants.length, 0);
    const opened = folder({
      id: "reopened",
      name: "Reopened",
      hideFromUnauthorized: reopen.hideFromUnauthorized,
      grants: [],
    });
    assert.equal(folderIsOpen(opened), true);
  });

  it("blocks writing grants onto a folder from another workspace", () => {
    assert.equal(
      folderBelongsToWorkspace({ workspaceId: "workspace-b" }, "workspace-a"),
      false,
    );
    assert.equal(
      folderBelongsToWorkspace({ workspaceId: "workspace-a" }, "workspace-a"),
      true,
    );
    assert.equal(folderBelongsToWorkspace(null, "workspace-a"), false);
  });

  it("blocks an editor with view and no review grant from reviewing", () => {
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "view", {
        membershipRole: "EDITOR",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "review", {
        membershipRole: "EDITOR",
      }),
      false,
    );
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "admin", {
        membershipRole: "EDITOR",
      }),
      false,
    );
  });

  it("lets a review-grant holder and an admin review", () => {
    const reviewFolders = [
      folder({
        id: "review-desk",
        name: "Review desk",
        grants: [
          {
            roleId: designer,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: false,
          },
        ],
      }),
    ];
    const reviewById = new Map(reviewFolders.map((row) => [row.id, row]));
    assert.equal(
      canFolderPermission("review-desk", reviewById, memberRoles, "review", {
        membershipRole: "EDITOR",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "review", {
        membershipRole: "ADMIN",
      }),
      true,
    );
  });

  it("lets owners still see every folder", () => {
    const accessible = accessibleFolderIds(folders, memberRoles, {
      membershipRole: "OWNER",
    });
    assert.equal(accessible.has("secret"), true);
    assert.equal(accessible.size, 4);
  });

  it("lets alwaysAccessible members view, and a real claim grant wins for holders", () => {
    const openView = folder({
      id: "lobby",
      name: "Lobby",
      hideFromUnauthorized: true,
      alwaysAccessible: true,
      grants: [
        {
          roleId: designer,
          canView: true,
          canClaim: true,
          canReview: false,
          canAdmin: false,
        },
      ],
    });
    const lobbyById = new Map([[openView.id, openView]]);
    assert.equal(
      canAccessFolder("lobby", lobbyById, new Set(), {
        membershipRole: "MEMBER",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("lobby", lobbyById, new Set(), "claim", {
        membershipRole: "MEMBER",
      }),
      false,
    );
    assert.equal(
      canEditTask("lobby", lobbyById, new Set(), {
        membershipRole: "MEMBER",
        userId: "viewer",
        createdById: "someone-else",
      }),
      false,
    );
    assert.equal(
      canFolderPermission("lobby", lobbyById, new Set([designer]), "claim", {
        membershipRole: "MEMBER",
      }),
      true,
    );
    const openAlways = folder({
      id: "open-always",
      name: "Open always",
      hideFromUnauthorized: false,
      alwaysAccessible: true,
    });
    const openAlwaysById = new Map([[openAlways.id, openAlways]]);
    assert.equal(
      canFolderPermission("open-always", openAlwaysById, new Set(), "claim", {
        membershipRole: "MEMBER",
      }),
      false,
    );
    assert.equal(
      canEditTask("lobby", lobbyById, new Set(), {
        membershipRole: "MEMBER",
        userId: "viewer",
        createdById: "viewer",
      }),
      false,
    );
    assert.deepEqual(localGrantForRole(openView, designer), {
      canView: true,
      canClaim: true,
      canReview: false,
      canAdmin: false,
    });
    assert.deepEqual(localGrantForRole(openView, "role-other"), {
      canView: true,
      canClaim: false,
      canReview: false,
      canAdmin: false,
    });
  });

  it("enforces claim and review separately from view", () => {
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "claim", {
        membershipRole: "MEMBER",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "review", {
        membershipRole: "MEMBER",
      }),
      false,
    );
    assert.equal(
      canFolderPermission("design", byId, memberRoles, "review", {
        membershipRole: "EDITOR",
      }),
      false,
    );
    assert.equal(
      canFolderPermission("secret", byId, memberRoles, "claim", {
        membershipRole: "MEMBER",
      }),
      false,
    );
  });

  it("keeps every task read path checking folder view", () => {
    const workspace = read("src/app/app/w/[workspaceId]/page.tsx");
    assert.match(workspace, /folderId: \{ in: countableFolderIds \}/);
    assert.match(workspace, /accessibleFolderIds\.has\(task\.folderId\)/);
    assert.match(workspace, /searchTaskRelevance/);
    assert.match(workspace, /previewAs/);

    const calendar = read("src/lib/calendar-tasks.ts");
    assert.match(calendar, /taskVisibleOnCalendar/);
    assert.match(calendar, /loadMembershipFolderAccess/);

    const digest = read("src/lib/weekly-digest.ts");
    assert.match(digest, /filterTasksByFolderView/);

    const deadlines = read("src/lib/deadline-notifications.ts");
    assert.match(deadlines, /filterTasksByFolderView/);

    const notifications = read("src/app/app/notifications/page.tsx");
    assert.match(notifications, /notificationShowsTaskCopy/);
    assert.match(notifications, /loadMembershipFolderAccess/);

    const chat = read("src/app/app/chat/page.tsx");
    assert.match(chat, /filterTasksByFolderView/);

    const pulse = read("src/app/api/pulse/route.ts");
    assert.match(pulse, /accessibleFolderIds/);

    const roleActions = read("src/app/actions/roles.ts");
    assert.match(roleActions, /workspaceAdmin/);
    assert.match(roleActions, /alwaysAccessible: nextAlwaysAccessible/);
    assert.match(
      roleActions,
      /workspaceAdmin\s*\?\s*String\(formData\.get\("alwaysAccessible"/,
    );
    assert.match(roleActions, /hideFromUnauthorized/);
    assert.match(roleActions, /planMatrixGrantChange/);
    assert.match(roleActions, /confirmRestrict/);
    assert.match(roleActions, /restrictedZeroRolesSaveError/);
    assert.match(roleActions, /permission: "admin"/);

    const roles = read("src/app/components/workspace-roles-panel.tsx");
    assert.match(roles, /canView/);
    assert.match(roles, /canClaim/);
    assert.match(roles, /canReview/);
    assert.match(roles, /canAdmin/);
    assert.match(roles, /Preview as member|setFolderRolePermissionsAction/);

    const preview = read("src/app/components/folder-preview-bar.tsx");
    assert.match(preview, /Preview as member/);

    const claim = read("src/app/actions/tasks.ts");
    assert.match(claim, /"claim"/);
    assert.match(claim, /"review"/);

    const secret = folder({
      id: "secret-read",
      name: "Secret read",
      hideFromUnauthorized: true,
      grants: [
        {
          roleId: designer,
          canView: true,
          canClaim: true,
          canReview: false,
          canAdmin: false,
        },
      ],
    });
    const open = folder({ id: "open-read", name: "Open read" });
    const byId = new Map([
      [secret.id, secret],
      [open.id, open],
    ]);
    const outsider = accessibleFolderIds([secret, open], new Set(), {
      membershipRole: "MEMBER",
    });
    const holder = accessibleFolderIds([secret, open], new Set([designer]), {
      membershipRole: "MEMBER",
    });
    assert.equal(outsider.has("secret-read"), false);
    assert.equal(outsider.has("open-read"), true);
    assert.equal(holder.has("secret-read"), true);
    assert.equal(
      canAccessFolder("secret-read", byId, new Set(), { membershipRole: "MEMBER" }),
      false,
    );
  });

  it("keeps role ids, grants, and hidden folder ids out of non-manager payloads", () => {
    assert.deepEqual(
      managerFolderPayload(false, ["role-a", "role-b"], []),
      [],
    );
    assert.deepEqual(
      managerFolderPayload(false, ["Admin"], []),
      [],
    );
    assert.equal(managerFolderPayload(false, true, false), false);
    assert.deepEqual(
      managerFolderPayload(true, ["role-a"], []),
      ["role-a"],
    );
    const hidden = buildFolderVisibility(
      [
        folder({
          id: "secret",
          name: "Secret",
          hideFromUnauthorized: true,
          grants: [
            {
              roleId: "insiders",
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          ],
        }),
      ],
      new Set(),
      { membershipRole: "MEMBER" },
    );
    assert.equal(
      hidden.some((folder) => folder.id === "secret" && folder.canAccess),
      false,
    );
    assert.equal(
      hidden.some((folder) => folder.id === "secret"),
      false,
    );
  });

  it("lets a child review grant win under an alwaysAccessible parent for holders only", () => {
    const parent = folder({
      id: "always-parent",
      name: "Always parent",
      hideFromUnauthorized: true,
      alwaysAccessible: true,
    });
    const child = folder({
      id: "review-child-aa",
      name: "Review child",
      parentId: "always-parent",
      hideFromUnauthorized: true,
      grants: [
        {
          roleId: designer,
          canView: true,
          canClaim: true,
          canReview: true,
          canAdmin: true,
        },
      ],
    });
    const byId = new Map([
      [parent.id, parent],
      [child.id, child],
    ]);
    assert.equal(
      canFolderPermission("review-child-aa", byId, new Set([designer]), "review", {
        membershipRole: "MEMBER",
      }),
      true,
    );
    assert.equal(
      canAccessFolder("review-child-aa", byId, new Set(), {
        membershipRole: "MEMBER",
      }),
      false,
    );
    assert.equal(
      canFolderPermission("review-child-aa", byId, new Set(), "review", {
        membershipRole: "MEMBER",
      }),
      false,
    );
  });

  it("lets a child review and admin grant win under an open parent with no grants", () => {
    const parent = folder({ id: "open-parent", name: "Open parent" });
    const child = folder({
      id: "review-child",
      name: "Review child",
      parentId: "open-parent",
      hideFromUnauthorized: true,
      grants: [
        {
          roleId: designer,
          canView: true,
          canClaim: true,
          canReview: true,
          canAdmin: true,
        },
      ],
    });
    const byId = new Map([
      [parent.id, parent],
      [child.id, child],
    ]);
    assert.equal(
      canFolderPermission("review-child", byId, new Set([designer]), "review", {
        membershipRole: "MEMBER",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("review-child", byId, new Set([designer]), "admin", {
        membershipRole: "MEMBER",
      }),
      true,
    );
    assert.equal(
      canFolderPermission("review-child", byId, new Set([designer]), "claim", {
        membershipRole: "MEMBER",
      }),
      true,
    );
  });
});
