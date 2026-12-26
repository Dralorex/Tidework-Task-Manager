"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createWorkspaceRoleAction,
  deleteWorkspaceRoleAction,
  setFolderRolePermissionsAction,
  setWorkspaceRoleHideFoldersAction,
} from "@/app/actions/roles";
import {
  minGrantFlags,
  OPEN_FOLDER_GRANT,
} from "@/lib/folder-permissions";
import { ChatSidebarSection } from "@/app/components/chat-sidebar-section";
import { blinkRing } from "@/app/components/onboarding-prompt";
import { useWorkspaceOnboarding } from "@/app/components/workspace-onboarding-context";
import {
  isRoleCreateStep,
  nextRoleCreateStep,
} from "@/lib/workspace-onboarding";
import { confirmDelete } from "@/lib/confirm";
import { enterAdvancesFocus } from "@/lib/form-keyboard";

type FolderGrantView = {
  folderId: string;
  roleId: string;
  canView: boolean;
  canClaim: boolean;
  canReview: boolean;
  canAdmin: boolean;
};

type MatrixFolder = {
  id: string;
  name: string;
  parentId: string | null;
  restricted: boolean;
  alwaysAccessible: boolean;
  updatedAt?: string;
};

function localMatrixGrant(
  folder: MatrixFolder,
  roleId: string,
  grants: FolderGrantView[],
) {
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
    grants.find(
      (grant) => grant.folderId === folder.id && grant.roleId === roleId,
    ) ?? {
      canView: false,
      canClaim: false,
      canReview: false,
      canAdmin: false,
    }
  );
}

function grantFor(
  folder: MatrixFolder,
  roleId: string,
  grants: FolderGrantView[],
  folders: MatrixFolder[],
) {
  let grant = localMatrixGrant(folder, roleId, grants);
  let parentId = folder.parentId;
  const seen = new Set<string>([folder.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = folders.find((row) => row.id === parentId);
    if (!parent) break;
    grant = minGrantFlags(grant, localMatrixGrant(parent, roleId, grants));
    parentId = parent.parentId;
  }
  return grant;
}

function folderDepth(folder: MatrixFolder, folders: MatrixFolder[]) {
  let depth = 0;
  let parentId = folder.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    depth += 1;
    parentId = folders.find((row) => row.id === parentId)?.parentId ?? null;
  }
  return depth;
}

export function WorkspaceRolesPanel({
  workspaceId,
  roles,
  folders = [],
  grants = [],
  canManage,
}: {
  workspaceId: string;
  roles: {
    id: string;
    name: string;
    memberCount: number;
    hideFolders: boolean;
  }[];
  folders?: MatrixFolder[];
  grants?: FolderGrantView[];
  canManage: boolean;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { active, track, step, setStep, blink } = useWorkspaceOnboarding();

  const guidingRoles =
    active && track === "full" && canManage && isRoleCreateStep(step);

  // Keep Roles open during the tour after the user opens it themselves
  // (do not auto-open on roles-open — they tap Continue, then open the tab).
  useEffect(() => {
    if (guidingRoles && step !== "roles-open") setOpen(true);
  }, [guidingRoles, step]);

  // If Roles is already expanded when we land on roles-open, advance.
  useEffect(() => {
    if (active && step === "roles-open" && open) {
      setStep("roles-intro");
    }
  }, [active, step, open, setStep]);

  function advanceFrom(current: typeof step) {
    if (!active || track !== "full") return;
    if (step !== current) return;
    setStep(nextRoleCreateStep(current));
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("name", name.trim());
      const result = await createWorkspaceRoleAction(null, fd);
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      setName("");
      if (active && track === "full" && step === "roles-create") {
        setStep("roles-list");
      }
      try {
        router.refresh();
      } catch {
        setError("Saved. Reload if the page does not update.");
      }
    });
  }

  function remove(roleId: string, roleName: string) {
    if (!confirmDelete(`role “${roleName}”`)) return;
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("roleId", roleId);
      const result = await deleteWorkspaceRoleAction(null, fd);
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      try {
        router.refresh();
      } catch {
        setError("Saved. Reload if the page does not update.");
      }
    });
  }

  function saveGrant(
    roleId: string,
    folder: MatrixFolder,
    next: {
      canView: boolean;
      canClaim: boolean;
      canReview: boolean;
      canAdmin: boolean;
    },
  ) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("folderId", folder.id);
      fd.set("roleId", roleId);
      fd.set("canView", next.canView ? "1" : "0");
      fd.set("canClaim", next.canClaim ? "1" : "0");
      fd.set("canReview", next.canReview ? "1" : "0");
      fd.set("canAdmin", next.canAdmin ? "1" : "0");
      fd.set("expectedUpdatedAt", folder.updatedAt ?? "");
      let result = await setFolderRolePermissionsAction(null, fd);
      if (result && !result.ok && result.needsConfirm) {
        if (!window.confirm(result.error)) return;
        fd.set("confirmRestrict", result.confirmKey ?? "");
        result = await setFolderRolePermissionsAction(null, fd);
      }
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      try {
        router.refresh();
      } catch {
        setError("Saved. Reload if the page does not update.");
      }
    });
  }

  function toggleHideFolders(roleId: string, hideFolders: boolean) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("roleId", roleId);
      fd.set("hideFolders", hideFolders ? "1" : "0");
      const result = await setWorkspaceRoleHideFoldersAction(null, fd);
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      if (active && track === "full" && step === "roles-hide") {
        setStep("roles-hide-info");
      }
      router.refresh();
    });
  }

  return (
    <div className="tide-panel p-4">
      <ChatSidebarSection
        id="workspace-roles"
        title="Roles"
        description="Custom roles control who can view, claim, review, and manage each folder. Members can hold several at once."
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next && active && step === "roles-open") {
            setStep("roles-intro");
          }
        }}
        blinkHeader={blink("roles-header")}
      >
        <ul className="space-y-3 text-sm">
          {roles.map((role, index) => (
            <li
              key={role.id}
              className="space-y-1.5 text-[color:var(--tide-deep)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium">
                  {role.name}
                  <span className="ml-1.5 text-[11px] font-normal text-[color:var(--tide-deep)]/50">
                    {role.memberCount} member
                    {role.memberCount === 1 ? "" : "s"}
                  </span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    disabled={pending}
                    className="shrink-0 text-xs text-[color:var(--tide-coral)] hover:underline disabled:opacity-50"
                    onClick={() => remove(role.id, role.name)}
                  >
                    Delete
                  </button>
                ) : null}
              </div>
              {canManage ? (
                <label
                  className={`flex cursor-pointer items-start gap-2 rounded-md px-1 py-0.5 text-xs text-[color:var(--tide-deep)]/80 ${
                    index === 0 ? blinkRing(blink("roles-hide")) : ""
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    data-onboarding={
                      index === 0 ? "roles-hide" : undefined
                    }
                    checked={role.hideFolders}
                    disabled={pending}
                    onChange={(e) =>
                      toggleHideFolders(role.id, e.target.checked)
                    }
                  />
                  <span>
                    Hide folders with this role
                    <span className="mt-0.5 block text-[11px] font-normal text-[color:var(--tide-deep)]/50">
                      Unauthorized members won’t see those folders at all.
                    </span>
                  </span>
                </label>
              ) : role.hideFolders ? (
                <p className="text-[11px] text-[color:var(--tide-deep)]/50">
                  Hides folders from unauthorized members
                </p>
              ) : null}
              {folders.length > 0 ? (
                <div className="overflow-x-auto rounded-md border border-[color:var(--tide-deep)]/10">
                  <table className="w-full min-w-[18rem] text-left text-[11px]">
                    <thead>
                      <tr className="text-[color:var(--tide-deep)]/60">
                        <th className="px-2 py-1 font-medium">Folder</th>
                        <th className="px-1 py-1 font-medium">View</th>
                        <th className="px-1 py-1 font-medium">Claim</th>
                        <th className="px-1 py-1 font-medium">Review</th>
                        <th className="px-1 py-1 font-medium">Admin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {folders.map((folder) => {
                        const grant = grantFor(folder, role.id, grants, folders);
                        const local = localMatrixGrant(folder, role.id, grants);
                        const depth = folderDepth(folder, folders);
                        return (
                          <tr key={folder.id} className="border-t border-[color:var(--tide-deep)]/8">
                            <td
                              className="max-w-[8rem] truncate px-2 py-1"
                              style={{ paddingLeft: `${8 + depth * 10}px` }}
                              title={folder.name}
                            >
                              {folder.name}
                              {folder.alwaysAccessible ? (
                                <span className="mt-0.5 block text-[10px] font-normal text-[color:var(--tide-deep)]/50">
                                  View for everyone
                                </span>
                              ) : !folder.restricted ? (
                                <span className="mt-0.5 block text-[10px] font-normal text-[color:var(--tide-deep)]/50">
                                  Open to everyone
                                </span>
                              ) : null}
                            </td>
                            {(
                              [
                                ["canView", grant.canView],
                                ["canClaim", grant.canClaim],
                                ["canReview", grant.canReview],
                                ["canAdmin", grant.canAdmin],
                              ] as const
                            ).map(([key, checked]) => (
                              <td key={key} className="px-1 py-1">
                                <input
                                  type="checkbox"
                                  aria-label={`${role.name} ${key} ${folder.name}`}
                                  checked={checked}
                                  disabled={
                                    !canManage ||
                                    pending ||
                                    (folder.alwaysAccessible && key === "canView") ||
                                    (key !== "canView" && !grant.canView) ||
                                    (local[key] && !grant[key])
                                  }
                                  title={
                                    local[key] && !grant[key]
                                      ? "A parent folder caps this grant. The stored child grant stays until you change it on a folder that allows it."
                                      : undefined
                                  }
                                  onChange={(event) => {
                                    const on = event.target.checked;
                                    const next = {
                                      canView: local.canView,
                                      canClaim: local.canClaim,
                                      canReview: local.canReview,
                                      canAdmin: local.canAdmin,
                                      [key]: on,
                                    };
                                    if (folder.alwaysAccessible) next.canView = true;
                                    if (key === "canView" && !on) {
                                      next.canClaim = false;
                                      next.canReview = false;
                                      next.canAdmin = false;
                                    }
                                    if (key !== "canView" && on) next.canView = true;
                                    saveGrant(role.id, folder, next);
                                  }}
                                />
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </li>
          ))}
          {roles.length === 0 ? (
            <li className="text-xs text-[color:var(--tide-deep)]/55">
              No custom roles yet.
            </li>
          ) : null}
        </ul>

        {canManage ? (
          <form
            onSubmit={create}
            onKeyDown={enterAdvancesFocus}
            className="mt-3 flex flex-col gap-2"
          >
            <input
              type="text"
              inputMode="text"
              enterKeyHint="next"
              autoCapitalize="sentences"
              value={name}
              data-onboarding="roles-name"
              onChange={(e) => {
                const v = e.target.value;
                setName(v);
                if (
                  active &&
                  step === "roles-name" &&
                  v.trim().length > 0
                ) {
                  advanceFrom("roles-name");
                }
              }}
              placeholder="New role name"
              className={`tide-input text-sm ${blinkRing(blink("roles-name"))}`}
              required
            />
            <button
              type="submit"
              data-onboarding="roles-create"
              disabled={pending || !name.trim()}
              className={`tide-btn-secondary text-sm disabled:opacity-50 ${blinkRing(blink("roles-create"))}`}
            >
              {pending ? "Saving…" : "Create role"}
            </button>
          </form>
        ) : null}
        {error ? (
          <p className="mt-2 text-xs text-[color:var(--tide-coral)]">
            {error}
          </p>
        ) : null}
      </ChatSidebarSection>
    </div>
  );
}
