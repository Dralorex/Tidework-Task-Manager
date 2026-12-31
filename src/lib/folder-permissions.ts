import type { Role } from "@/generated/prisma/client";

function canManagePeople(role: Role) {
  return role === "OWNER" || role === "ADMIN";
}

export type FolderPermission = "view" | "claim" | "review" | "admin";

export function managerFolderPayload<T>(canManage: boolean, value: T, empty: T): T {
  return canManage ? value : empty;
}

export function folderManagerClientFields<RoleOption>(
  canManage: boolean,
  row:
    | {
        requiredRoleIds?: string[];
        hideFromUnauthorized?: boolean;
        alwaysVisible?: boolean;
        alwaysAccessible?: boolean;
      }
    | null
    | undefined,
  roleOptions: RoleOption[],
) {
  return {
    workspaceRoles: managerFolderPayload(canManage, roleOptions, [] as RoleOption[]),
    requiredRoleIds: managerFolderPayload(canManage, row?.requiredRoleIds ?? [], []),
    hideFromUnauthorized: managerFolderPayload(
      canManage,
      row?.hideFromUnauthorized ?? false,
      false,
    ),
    alwaysVisible: managerFolderPayload(canManage, row?.alwaysVisible ?? false, false),
    alwaysAccessible: managerFolderPayload(
      canManage,
      row?.alwaysAccessible ?? false,
      false,
    ),
  };
}

export type FolderGrant = {
  roleId: string;
  canView: boolean;
  canClaim: boolean;
  canReview: boolean;
  canAdmin: boolean;
};

export type FolderAccessRow = {
  id: string;
  parentId: string | null;
  name: string;
  requiredRoleIds: string[];
  /** Per-role view / claim / review / admin. Empty means the folder is open. */
  grants: FolderGrant[];
  /** Hide from unauthorized members instead of showing locked. */
  hideFromUnauthorized: boolean;
  /** Always show in the tree; overrides hide rules. Does not grant access. */
  alwaysVisible: boolean;
  /** Anyone may view this folder. Claim, review, and admin still need a real grant. */
  alwaysAccessible: boolean;
  /** True when any required role has hideFolders enabled. */
  roleHidesFolder: boolean;
};

export type FolderVisibility = FolderAccessRow & {
  /** User may open this folder and see its contents. */
  canAccess: boolean;
  /** User may see this folder in the tree (locked or open). */
  visible: boolean;
  locked: boolean;
};

export type FolderVisibilityOpts = {
  /** Membership.role — Owner/Admin always see and access. */
  membershipRole?: Role | null;
  /** Role ids that have hideFolders=true (workspace-wide). */
  hideFolderRoleIds?: ReadonlySet<string>;
};

export const OPEN_FOLDER_GRANT = {
  canView: true,
  canClaim: true,
  canReview: false,
  canAdmin: false,
} as const;

type FolderRoleSource = {
  roleId: string;
  canView?: boolean | null;
  canClaim?: boolean | null;
  canReview?: boolean | null;
  canAdmin?: boolean | null;
  role?: { hideFolders: boolean } | null;
};

export function toFolderAccessRow(folder: {
  id: string;
  parentId: string | null;
  name: string;
  hideFromUnauthorized: boolean;
  alwaysVisible: boolean;
  alwaysAccessible: boolean;
  requiredRoles: FolderRoleSource[];
}): FolderAccessRow {
  const grants = folder.requiredRoles.map((row) => ({
    roleId: row.roleId,
    canView: row.canView ?? true,
    canClaim: row.canClaim ?? true,
    canReview: row.canReview ?? false,
    canAdmin: row.canAdmin ?? false,
  }));
  return {
    id: folder.id,
    parentId: folder.parentId,
    name: folder.name,
    grants,
    requiredRoleIds: grants.filter((grant) => grant.canView).map((grant) => grant.roleId),
    hideFromUnauthorized: folder.hideFromUnauthorized,
    alwaysVisible: folder.alwaysVisible,
    alwaysAccessible: folder.alwaysAccessible,
    roleHidesFolder: folder.requiredRoles.some((row) => row.role?.hideFolders),
  };
}

/**
 * Empty grants are open only when the folder is not marked restricted.
 * Revoking the last grant keeps hideFromUnauthorized so the folder stays closed.
 */
export function folderIsOpen(
  folder: Pick<FolderAccessRow, "grants" | "requiredRoleIds"> & {
    hideFromUnauthorized?: boolean;
  },
) {
  const empty = folder.grants
    ? folder.grants.length === 0
    : folder.requiredRoleIds.length === 0;
  if (!empty) return false;
  return folder.hideFromUnauthorized !== true;
}

/**
 * What a new child folder takes from its parent. Null when the parent is open,
 * so the child is open too. Every way of creating a subfolder uses this.
 */
export function inheritedChildAccess(parent: {
  alwaysAccessible: boolean;
  hideFromUnauthorized: boolean;
  requiredRoles: Array<FolderGrantFlags & { roleId: string }>;
}) {
  const open =
    !parent.alwaysAccessible &&
    folderIsOpen({
      grants: parent.requiredRoles,
      requiredRoleIds: parent.requiredRoles
        .filter((row) => row.canView)
        .map((row) => row.roleId),
      hideFromUnauthorized: parent.hideFromUnauthorized,
    });
  if (open) return null;
  return {
    hideFromUnauthorized:
      parent.alwaysAccessible ||
      parent.hideFromUnauthorized ||
      parent.requiredRoles.length > 0,
    alwaysAccessible: parent.alwaysAccessible,
    grants: parent.requiredRoles.map((row) => ({
      roleId: row.roleId,
      canView: row.canView,
      canClaim: row.canClaim,
      canReview: row.canReview,
      canAdmin: row.canAdmin,
    })),
  };
}

export function folderBelongsToWorkspace(
  folder: { workspaceId: string } | null | undefined,
  workspaceId: string,
) {
  return Boolean(folder && folder.workspaceId === workspaceId);
}

export type FolderGrantFlags = {
  canView: boolean;
  canClaim: boolean;
  canReview: boolean;
  canAdmin: boolean;
};

/** After a grant edit, decide whether the folder stays restricted. */
export function planFolderGrantWrite(opts: {
  grants: Map<string, FolderGrantFlags>;
  allOpen: boolean;
}): {
  open: boolean;
  hideFromUnauthorized: boolean;
  grants: Array<FolderGrantFlags & { roleId: string }>;
} {
  if (opts.allOpen) {
    return { open: true, hideFromUnauthorized: false, grants: [] };
  }
  if (opts.grants.size === 0) {
    return { open: false, hideFromUnauthorized: true, grants: [] };
  }
  return {
    open: false,
    hideFromUnauthorized: true,
    grants: [...opts.grants.entries()].map(([roleId, grant]) => ({
      roleId,
      ...grant,
    })),
  };
}

export type MatrixFolderView = {
  id: string;
  parentId: string | null;
  restricted: boolean;
  alwaysAccessible: boolean;
};

export type MatrixGrantView = {
  folderId: string;
  roleId: string;
} & FolderGrantFlags;

export function localMatrixGrant(
  folder: MatrixFolderView,
  roleId: string,
  grants: MatrixGrantView[],
): FolderGrantFlags {
  const stored =
    grants.find(
      (grant) => grant.folderId === folder.id && grant.roleId === roleId,
    ) ?? null;
  if (folder.alwaysAccessible) {
    return {
      canView: true,
      canClaim: Boolean(stored?.canClaim),
      canReview: Boolean(stored?.canReview),
      canAdmin: Boolean(stored?.canAdmin),
    };
  }
  if (!folder.restricted) return { ...OPEN_FOLDER_GRANT };
  return (
    stored ?? {
      canView: false,
      canClaim: false,
      canReview: false,
      canAdmin: false,
    }
  );
}

/** Matrix display grant. Always-accessible and open ancestors are a view floor only. */
export function matrixGrantFor(
  folder: MatrixFolderView,
  roleId: string,
  grants: MatrixGrantView[],
  folders: MatrixFolderView[],
): FolderGrantFlags {
  let grant = localMatrixGrant(folder, roleId, grants);
  let parentId = folder.parentId;
  const seen = new Set<string>([folder.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = folders.find((row) => row.id === parentId);
    if (!parent) break;
    if (!parent.alwaysAccessible && parent.restricted) {
      grant = minGrantFlags(grant, localMatrixGrant(parent, roleId, grants));
    }
    parentId = parent.parentId;
  }
  return grant;
}

const NO_FOLDER_GRANT: FolderGrantFlags = {
  canView: false,
  canClaim: false,
  canReview: false,
  canAdmin: false,
};

function grantFlagsEqual(a: FolderGrantFlags, b: FolderGrantFlags) {
  return (
    a.canView === b.canView &&
    a.canClaim === b.canClaim &&
    a.canReview === b.canReview &&
    a.canAdmin === b.canAdmin
  );
}

function effectiveRoleGrant(
  folderOpen: boolean,
  grant: FolderGrantFlags | undefined,
): FolderGrantFlags {
  if (folderOpen) return { ...OPEN_FOLDER_GRANT };
  return grant ? { ...grant } : { ...NO_FOLDER_GRANT };
}

/**
 * First matrix edit on an open folder seeds every role at view+claim, then
 * applies the change. Restricting a role requires confirmation.
 */
export function planMatrixGrantChange(opts: {
  roleIds: string[];
  existingGrants: Map<string, FolderGrantFlags>;
  folderOpen: boolean;
  roleId: string;
  next: FolderGrantFlags;
}): {
  unchangedOpen: boolean;
  grants: Map<string, FolderGrantFlags>;
  allOpen: boolean;
  losingRoleIds: string[];
} {
  const grants = new Map(
    [...opts.existingGrants.entries()].map(([roleId, grant]) => [
      roleId,
      { ...grant },
    ]),
  );

  if (opts.folderOpen) {
    const unchanged = grantFlagsEqual(opts.next, OPEN_FOLDER_GRANT);
    if (unchanged) {
      return {
        unchangedOpen: true,
        grants,
        allOpen: true,
        losingRoleIds: [],
      };
    }
    for (const roleId of opts.roleIds) {
      grants.set(roleId, { ...OPEN_FOLDER_GRANT });
    }
  }

  if (
    !opts.next.canView &&
    !opts.next.canClaim &&
    !opts.next.canReview &&
    !opts.next.canAdmin
  ) {
    grants.delete(opts.roleId);
  } else {
    grants.set(opts.roleId, { ...opts.next });
  }

  const allOpen =
    opts.roleIds.length > 0 &&
    opts.roleIds.every((roleId) => {
      const grant = grants.get(roleId);
      return Boolean(grant && grantFlagsEqual(grant, OPEN_FOLDER_GRANT));
    });

  const losingRoleIds = opts.roleIds.filter((roleId) => {
    const before = effectiveRoleGrant(
      opts.folderOpen,
      opts.existingGrants.get(roleId),
    );
    const after = allOpen
      ? OPEN_FOLDER_GRANT
      : (grants.get(roleId) ?? NO_FOLDER_GRANT);
    return (
      (before.canView && !after.canView) ||
      (before.canClaim && !after.canClaim) ||
      (before.canReview && !after.canReview) ||
      (before.canAdmin && !after.canAdmin)
    );
  });

  return { unchangedOpen: false, grants, allOpen, losingRoleIds };
}

export function restrictedZeroRolesSaveError(
  access: string,
  roleIds: string[],
): string | null {
  if (access === "all") return null;
  if (roleIds.length > 0) return null;
  return "Select at least one role, or open this folder to everyone.";
}

export function emptyGrantsHideSaveError(
  access: string,
  hideFromUnauthorized: boolean,
): string | null {
  if (access === "all" && hideFromUnauthorized) {
    return "A hidden folder needs at least one role. Open it to everyone, or keep a role.";
  }
  return null;
}

/** Open→restricted and auto-reopen both change who can see the folder. */
export function folderGrantTransitionNeedsConfirm(opts: {
  folderOpen: boolean;
  allOpen: boolean;
  losingRoleIds: string[];
}): boolean {
  if (opts.losingRoleIds.length > 0) return true;
  if (opts.folderOpen && !opts.allOpen) return true;
  if (!opts.folderOpen && opts.allOpen) return true;
  return false;
}

/**
 * Legacy bulk save: first write on an open folder seeds every role at
 * view+claim so a subset of roleIds cannot drop the others.
 */
export function planLegacyFolderGrantChange(opts: {
  roleIds: string[];
  existingGrants: Map<string, FolderGrantFlags>;
  folderOpen: boolean;
  access: string;
  selectedRoleIds: string[];
}): {
  grants: Map<string, FolderGrantFlags>;
  allOpen: boolean;
  losingRoleIds: string[];
} {
  if (opts.access === "all") {
    return {
      grants: new Map(),
      allOpen: true,
      losingRoleIds: [],
    };
  }

  const grants = new Map<string, FolderGrantFlags>();
  if (opts.folderOpen) {
    for (const roleId of opts.selectedRoleIds) {
      grants.set(roleId, { ...OPEN_FOLDER_GRANT });
    }
  } else {
    for (const roleId of opts.selectedRoleIds) {
      const previous = opts.existingGrants.get(roleId);
      grants.set(roleId, previous ? { ...previous } : { ...OPEN_FOLDER_GRANT });
    }
  }

  const allOpen =
    opts.roleIds.length > 0 &&
    opts.roleIds.every((roleId) => {
      const grant = grants.get(roleId);
      return Boolean(grant && grantFlagsEqual(grant, OPEN_FOLDER_GRANT));
    });

  const losingRoleIds = opts.roleIds.filter((roleId) => {
    const before = effectiveRoleGrant(
      opts.folderOpen,
      opts.existingGrants.get(roleId),
    );
    const after = allOpen
      ? OPEN_FOLDER_GRANT
      : (grants.get(roleId) ?? NO_FOLDER_GRANT);
    return (
      (before.canView && !after.canView) ||
      (before.canClaim && !after.canClaim) ||
      (before.canReview && !after.canReview) ||
      (before.canAdmin && !after.canAdmin)
    );
  });

  return { grants, allOpen, losingRoleIds };
}

function grantsOf(folder: FolderAccessRow): FolderGrant[] {
  if (folder.grants) return folder.grants;
  return folder.requiredRoleIds.map((roleId) => ({
    roleId,
    ...OPEN_FOLDER_GRANT,
  }));
}

export function userMatchesFolderRoles(
  userRoleIds: ReadonlySet<string>,
  requiredRoleIds: string[],
) {
  if (requiredRoleIds.length === 0) return true;
  return requiredRoleIds.some((id) => userRoleIds.has(id));
}

function matchingGrant(
  folder: FolderAccessRow,
  userRoleIds: ReadonlySet<string>,
  flag: keyof Omit<FolderGrant, "roleId">,
) {
  return grantsOf(folder).some(
    (grant) => userRoleIds.has(grant.roleId) && grant[flag],
  );
}

function isPrivilegedViewer(membershipRole?: Role | null) {
  return Boolean(membershipRole && canManagePeople(membershipRole));
}

function folderAllowsView(
  folder: FolderAccessRow,
  userRoleIds: ReadonlySet<string>,
) {
  if (folder.alwaysAccessible) return true;
  if (folderIsOpen(folder)) return true;
  return matchingGrant(folder, userRoleIds, "canView");
}

/**
 * Access requires view on this folder AND every ancestor,
 * unless a folder is marked alwaysAccessible (skips that folder’s role gate).
 * Owner/Admin bypass role gates.
 */
export function canAccessFolder(
  folderId: string,
  foldersById: Map<string, FolderAccessRow>,
  userRoleIds: ReadonlySet<string>,
  opts: FolderVisibilityOpts = {},
): boolean {
  if (isPrivilegedViewer(opts.membershipRole)) {
    return Boolean(foldersById.get(folderId));
  }

  let current: FolderAccessRow | undefined = foldersById.get(folderId);
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    if (!folderAllowsView(current, userRoleIds)) return false;
    current = current.parentId
      ? foldersById.get(current.parentId)
      : undefined;
  }
  return Boolean(foldersById.get(folderId));
}

function folderAllowsLocalPermission(
  folder: FolderAccessRow,
  userRoleIds: ReadonlySet<string>,
  permission: FolderPermission,
) {
  if (permission === "view") return folderAllowsView(folder, userRoleIds);
  if (permission === "claim") {
    if (folder.alwaysAccessible) {
      return matchingGrant(folder, userRoleIds, "canClaim");
    }
    if (folderIsOpen(folder)) return true;
    return matchingGrant(folder, userRoleIds, "canClaim");
  }
  if (permission === "review") {
    return matchingGrant(folder, userRoleIds, "canReview");
  }
  return matchingGrant(folder, userRoleIds, "canAdmin");
}

export function localGrantForRole(
  folder: Pick<
    FolderAccessRow,
    "grants" | "requiredRoleIds" | "hideFromUnauthorized" | "alwaysAccessible"
  >,
  roleId: string,
): FolderGrantFlags {
  if (folder.alwaysAccessible) {
    const grant = grantsOf(folder as FolderAccessRow).find(
      (row) => row.roleId === roleId,
    );
    return {
      canView: true,
      canClaim: Boolean(grant?.canClaim),
      canReview: Boolean(grant?.canReview),
      canAdmin: Boolean(grant?.canAdmin),
    };
  }
  if (folderIsOpen(folder)) return { ...OPEN_FOLDER_GRANT };
  const grant = grantsOf(folder as FolderAccessRow).find(
    (row) => row.roleId === roleId,
  );
  return grant
    ? {
        canView: grant.canView,
        canClaim: grant.canClaim,
        canReview: grant.canReview,
        canAdmin: grant.canAdmin,
      }
    : { canView: false, canClaim: false, canReview: false, canAdmin: false };
}

export function minGrantFlags(
  left: FolderGrantFlags,
  right: FolderGrantFlags,
): FolderGrantFlags {
  const canView = left.canView && right.canView;
  return {
    canView,
    canClaim: canView && left.canClaim && right.canClaim,
    canReview: canView && left.canReview && right.canReview,
    canAdmin: canView && left.canAdmin && right.canAdmin,
  };
}

export function canFolderPermission(
  folderId: string,
  foldersById: Map<string, FolderAccessRow>,
  userRoleIds: ReadonlySet<string>,
  permission: FolderPermission,
  opts: FolderVisibilityOpts = {},
): boolean {
  if (!canAccessFolder(folderId, foldersById, userRoleIds, opts)) return false;
  if (permission === "view") return true;
  if (isPrivilegedViewer(opts.membershipRole)) return true;

  let current: FolderAccessRow | undefined = foldersById.get(folderId);
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    const isTarget = current.id === folderId;
    const viewFloorAncestor =
      !isTarget && (folderIsOpen(current) || current.alwaysAccessible);
    if (
      !viewFloorAncestor &&
      !folderAllowsLocalPermission(current, userRoleIds, permission)
    ) {
      return false;
    }
    current = current.parentId
      ? foldersById.get(current.parentId)
      : undefined;
  }
  return Boolean(foldersById.get(folderId));
}

export function folderIsAlwaysAccessibleViewFloor(
  folderId: string,
  foldersById: Map<string, FolderAccessRow>,
) {
  let current = foldersById.get(folderId);
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    if (current.alwaysAccessible) return true;
    current = current.parentId ? foldersById.get(current.parentId) : undefined;
  }
  return false;
}

/**
 * Edit requires folder view, then claim, creator, or workspace admin-or-above.
 * View-only non-creators cannot edit. Hidden folders stay inaccessible.
 */
export function canEditTask(
  folderId: string,
  foldersById: Map<string, FolderAccessRow>,
  userRoleIds: ReadonlySet<string>,
  opts: FolderVisibilityOpts & { userId: string; createdById: string },
): boolean {
  if (!canAccessFolder(folderId, foldersById, userRoleIds, opts)) return false;
  if (isPrivilegedViewer(opts.membershipRole)) return true;
  if (
    opts.createdById === opts.userId &&
    !folderIsAlwaysAccessibleViewFloor(folderId, foldersById)
  ) {
    return true;
  }
  return canFolderPermission(folderId, foldersById, userRoleIds, "claim", opts);
}

/**
 * Delete requires folder view, then folder admin, creator, or workspace admin-or-above.
 * Claim-only non-creators cannot delete.
 */
export function canDeleteTask(
  folderId: string,
  foldersById: Map<string, FolderAccessRow>,
  userRoleIds: ReadonlySet<string>,
  opts: FolderVisibilityOpts & { userId: string; createdById: string },
): boolean {
  if (!canAccessFolder(folderId, foldersById, userRoleIds, opts)) return false;
  if (isPrivilegedViewer(opts.membershipRole)) return true;
  if (
    opts.createdById === opts.userId &&
    !folderIsAlwaysAccessibleViewFloor(folderId, foldersById)
  ) {
    return true;
  }
  return canFolderPermission(folderId, foldersById, userRoleIds, "admin", opts);
}

function shouldHideUnauthorized(folder: FolderAccessRow): boolean {
  if (folder.alwaysAccessible) return false;
  if (folder.alwaysVisible) return false;
  // No view means the folder and its tasks stay out of the tree.
  return true;
}

/**
 * Visibility:
 * - Owner/Admin see everything they can reach (parents ok).
 * - alwaysAccessible grants view to everyone. Claim, review, and admin still need a real grant.
 * - alwaysVisible forces show even when the member cannot view (still locked).
 * - Otherwise a folder the member cannot view is omitted, along with its descendants.
 */
export function buildFolderVisibility(
  folders: FolderAccessRow[],
  userRoleIds: ReadonlySet<string>,
  opts: FolderVisibilityOpts = {},
): FolderVisibility[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const privileged = isPrivilegedViewer(opts.membershipRole);
  const result: FolderVisibility[] = [];

  for (const folder of folders) {
    const parentsOk = folder.parentId
      ? canAccessFolder(folder.parentId, byId, userRoleIds, opts)
      : true;
    if (!parentsOk) continue;

    const canAccess = canAccessFolder(folder.id, byId, userRoleIds, opts);
    if (!canAccess && !privileged && shouldHideUnauthorized(folder)) {
      continue;
    }

    result.push({
      ...folder,
      canAccess,
      visible: true,
      locked: !canAccess,
    });
  }

  return result;
}

export function accessibleFolderIds(
  folders: FolderAccessRow[],
  userRoleIds: ReadonlySet<string>,
  opts: FolderVisibilityOpts = {},
): Set<string> {
  return new Set(
    buildFolderVisibility(folders, userRoleIds, opts)
      .filter((folder) => folder.canAccess)
      .map((folder) => folder.id),
  );
}

