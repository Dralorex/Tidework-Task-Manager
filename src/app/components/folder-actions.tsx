"use client";

import { isNextRedirectError } from "@/lib/next-redirect";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  deleteFolderAction,
  moveFolderAction,
  renameFolderAction,
} from "@/app/actions/tasks";
import { setFolderRolesAction } from "@/app/actions/roles";
import { confirmDelete } from "@/lib/confirm";
import { MenuSurface, menuItemClass } from "@/app/components/menu-surface";
import type { FolderMoveOption } from "@/lib/folder-tree";

type RoleOption = { id: string; name: string };

export function FolderActions({
  workspaceId,
  folderId,
  folderName,
  canManageRoles = false,
  workspaceRoles = [],
  requiredRoleIds = [],
  hideFromUnauthorized = false,
  alwaysVisible = false,
  alwaysAccessible = false,
  moveOptions = [],
  currentParentId = null,
  folderUpdatedAt = "",
}: {
  workspaceId: string;
  folderId: string;
  folderName: string;
  canManageRoles?: boolean;
  workspaceRoles?: RoleOption[];
  requiredRoleIds?: string[];
  hideFromUnauthorized?: boolean;
  alwaysVisible?: boolean;
  alwaysAccessible?: boolean;
  folderUpdatedAt?: string;
  /** Nest destinations (self + descendants already excluded). */
  moveOptions?: FolderMoveOption[];
  currentParentId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [panel, setPanel] = useState<"menu" | "access" | "move">("menu");
  const [name, setName] = useState(folderName);
  const [moveParentId, setMoveParentId] = useState<string>(
    currentParentId ?? "",
  );
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(requiredRoleIds),
  );
  const [accessMode, setAccessMode] = useState<"all" | "roles">(
    requiredRoleIds.length === 0 ? "all" : "roles",
  );
  const [hideUnauthorized, setHideUnauthorized] = useState(hideFromUnauthorized);
  const [alwaysShow, setAlwaysShow] = useState(alwaysVisible);
  const [alwaysAccess, setAlwaysAccess] = useState(alwaysAccessible);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  // What was last saved. It leads the props when a refresh fails.
  const [savedName, setSavedName] = useState(folderName);
  const [savedParentId, setSavedParentId] = useState(currentParentId ?? "");

  useEffect(() => {
    setName(folderName);
    setSavedName(folderName);
  }, [folderName]);

  useEffect(() => {
    setMoveParentId(currentParentId ?? "");
    setSavedParentId(currentParentId ?? "");
  }, [currentParentId]);

  useEffect(() => {
    setSelected(new Set(requiredRoleIds));
    setAccessMode(requiredRoleIds.length === 0 ? "all" : "roles");
    setHideUnauthorized(hideFromUnauthorized);
    setAlwaysShow(alwaysVisible);
    setAlwaysAccess(alwaysAccessible);
  }, [requiredRoleIds, hideFromUnauthorized, alwaysVisible, alwaysAccessible]);

  /** The change is already saved, so a failed refresh is not a failed change. */
  function refreshAfterSave() {
    try {
      router.refresh();
    } catch (error) {
      if (isNextRedirectError(error)) throw error;
      alert("Saved. Reload if the page does not update.");
    }
  }

  /** A redirect is Next's to handle, so it is never reported as a failure. */
  function reportUnlessRedirect(error: unknown, message: string) {
    if (isNextRedirectError(error)) throw error;
    alert(message);
  }

  function saveRename(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    const next = name.trim();
    const fd = new FormData();
    fd.set("workspaceId", workspaceId);
    fd.set("folderId", folderId);
    fd.set("name", next);
    startTransition(async () => {
      let result;
      try {
        result = await renameFolderAction(null, fd);
      } catch (error) {
        reportUnlessRedirect(error, "Could not rename that folder.");
        return;
      }
      if (!result?.ok) {
        alert(result?.error ?? "Could not rename that folder.");
        return;
      }
      setName(next);
      setSavedName(next);
      setRenaming(false);
      setOpen(false);
      refreshAfterSave();
    });
  }

  function remove() {
    if (!confirmDelete(`folder “${savedName}” and everything inside it`)) {
      return;
    }
    const fd = new FormData();
    fd.set("workspaceId", workspaceId);
    fd.set("folderId", folderId);
    startTransition(async () => {
      let result;
      try {
        result = await deleteFolderAction(null, fd);
      } catch (error) {
        setOpen(false);
        reportUnlessRedirect(error, "Could not delete that folder.");
        return;
      }
      setOpen(false);
      if (result?.ok) {
        if (result.resetUrl) router.push(result.resetUrl);
        else refreshAfterSave();
      } else alert(result?.error ?? "Could not delete that folder.");
    });
  }

  function saveAccess() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("folderId", folderId);
      fd.set("access", accessMode === "all" ? "all" : "roles");
      if (accessMode === "roles") {
        for (const id of selected) fd.append("roleId", id);
      }
      fd.set("hideFromUnauthorized", hideUnauthorized ? "1" : "0");
      fd.set("alwaysVisible", alwaysShow ? "1" : "0");
      fd.set("alwaysAccessible", alwaysAccess ? "1" : "0");
      if (folderUpdatedAt) fd.set("expectedUpdatedAt", folderUpdatedAt);
      let result = await setFolderRolesAction(null, fd);
      if (!result) {
        setError("Could not save folder access. Try again.");
        return;
      }
      if (!result.ok && result.needsConfirm) {
        if (!window.confirm(result.error)) return;
        fd.set("confirmRestrict", result.confirmKey ?? "");
        result = await setFolderRolesAction(null, fd);
      }
      if (!result || !result.ok) {
        setError(result?.error ?? "Could not save folder access. Try again.");
        return;
      }
      setOpen(false);
      setPanel("menu");
      refreshAfterSave();
    });
  }

  function close() {
    setOpen(false);
    setPanel("menu");
    setError(null);
    setMoveParentId(savedParentId);
    setSelected(new Set(requiredRoleIds));
    setAccessMode(requiredRoleIds.length === 0 ? "all" : "roles");
    setHideUnauthorized(hideFromUnauthorized);
    setAlwaysShow(alwaysVisible);
    setAlwaysAccess(alwaysAccessible);
  }

  function saveMove() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("folderId", folderId);
      fd.set("parentId", moveParentId);
      let result;
      try {
        result = await moveFolderAction(null, fd);
      } catch (error) {
        if (isNextRedirectError(error)) throw error;
        setError("Could not move that folder.");
        return;
      }
      if (!result || !result.ok) {
        setError(result?.error ?? "Could not move that folder.");
        return;
      }
      setSavedParentId(moveParentId);
      setOpen(false);
      setPanel("menu");
      refreshAfterSave();
    });
  }

  return (
    <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
      {renaming ? (
        <form
          onSubmit={saveRename}
          className="flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="tide-input max-w-[8rem] py-1 text-xs"
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
          <button
            type="submit"
            className="text-xs font-semibold text-[color:var(--tide-deep)]"
            onClick={(e) => e.stopPropagation()}
          >
            Save
          </button>
          <button
            type="button"
            className="text-xs text-[color:var(--tide-deep)]/55"
            onClick={(e) => {
              e.stopPropagation();
              setRenaming(false);
              setName(savedName);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <MenuSurface
          open={open}
          onClose={close}
          widthClass={
            panel === "access" || panel === "move"
              ? "min-w-[16rem]"
              : "min-w-[10rem]"
          }
          trigger={({ ref }) => (
            <button
              ref={ref}
              type="button"
              aria-label="Folder options"
              aria-expanded={open}
              className="rounded-md px-1.5 py-0.5 text-[color:var(--tide-deep)]/70 transition hover:bg-[color:var(--tide-deep)]/8 hover:text-[color:var(--tide-deep)]"
              onClick={(e) => {
                e.stopPropagation();
                setOpen((v) => !v);
                setPanel("menu");
              }}
            >
              ···
            </button>
          )}
        >
          {panel === "menu" ? (
            <>
              <button
                type="button"
                role="menuitem"
                className={menuItemClass()}
                onClick={() => {
                  setRenaming(true);
                  setOpen(false);
                }}
              >
                Rename
              </button>
              {moveOptions.length > 0 ? (
                <button
                  type="button"
                  role="menuitem"
                  className={menuItemClass()}
                  onClick={() => {
                    setMoveParentId(savedParentId);
                    setPanel("move");
                  }}
                >
                  Move…
                </button>
              ) : null}
              {canManageRoles ? (
                <button
                  type="button"
                  role="menuitem"
                  className={menuItemClass()}
                  onClick={() => setPanel("access")}
                >
                  Access roles…
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className={menuItemClass(true)}
                onClick={remove}
              >
                Delete
              </button>
            </>
          ) : null}

          {panel === "move" ? (
            <div className="max-h-80 space-y-2 overflow-y-auto px-3 py-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[color:var(--tide-deep)]/45">
                Nest “{savedName}” under
              </p>
              <select
                value={moveParentId}
                onChange={(e) => setMoveParentId(e.target.value)}
                className="tide-input w-full text-sm"
                aria-label="Destination folder"
              >
                {moveOptions.map((opt) => (
                  <option key={opt.id ?? "__root__"} value={opt.id ?? ""}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {error ? (
                <p className="text-xs text-[color:var(--tide-coral)]">{error}</p>
              ) : null}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  disabled={pending}
                  className="tide-btn-secondary !px-2.5 !py-1 text-xs disabled:opacity-50"
                  onClick={saveMove}
                >
                  {pending ? "Moving…" : "Move"}
                </button>
                <button
                  type="button"
                  className="text-xs text-[color:var(--tide-deep)]/55"
                  onClick={() => {
                    setError(null);
                    setPanel("menu");
                  }}
                >
                  Back
                </button>
              </div>
            </div>
          ) : null}

          {panel === "access" ? (
            <div className="max-h-80 space-y-2 overflow-y-auto px-3 py-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[color:var(--tide-deep)]/45">
                Who can open “{savedName}”
              </p>
              <label className="flex items-center gap-2 text-sm text-[color:var(--tide-deep)]">
                <input
                  type="radio"
                  name={`access-${folderId}`}
                  checked={accessMode === "all"}
                  onChange={() => setAccessMode("all")}
                />
                All members
              </label>
              <label className="flex items-center gap-2 text-sm text-[color:var(--tide-deep)]">
                <input
                  type="radio"
                  name={`access-${folderId}`}
                  checked={accessMode === "roles"}
                  onChange={() => setAccessMode("roles")}
                />
                Specific roles
              </label>
              {accessMode === "roles" ? (
                <ul className="space-y-1 border-t border-[color:var(--tide-deep)]/8 pt-2">
                  {workspaceRoles.map((role) => {
                    const checked = selected.has(role.id);
                    return (
                      <li key={role.id}>
                        <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm text-[color:var(--tide-deep)] hover:bg-[color:var(--tide-deep)]/8">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (next.has(role.id)) next.delete(role.id);
                                else next.add(role.id);
                                return next;
                              });
                            }}
                          />
                          {role.name}
                        </label>
                      </li>
                    );
                  })}
                  {workspaceRoles.length === 0 ? (
                    <li className="text-xs text-[color:var(--tide-deep)]/55">
                      Create a role first.
                    </li>
                  ) : null}
                </ul>
              ) : null}

              <div className="space-y-2 border-t border-[color:var(--tide-deep)]/8 pt-2">
                <label className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-sm text-[color:var(--tide-deep)] hover:bg-[color:var(--tide-deep)]/8">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={hideUnauthorized}
                    onChange={(e) => setHideUnauthorized(e.target.checked)}
                  />
                  <span>
                    Hide from unauthorized
                    <span className="mt-0.5 block text-[11px] font-normal text-[color:var(--tide-deep)]/55">
                      Don’t show a locked folder to people without access.
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-sm text-[color:var(--tide-deep)] hover:bg-[color:var(--tide-deep)]/8">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={alwaysShow}
                    onChange={(e) => setAlwaysShow(e.target.checked)}
                  />
                  <span>
                    Always show
                    <span className="mt-0.5 block text-[11px] font-normal text-[color:var(--tide-deep)]/55">
                      Overrides hide rules — always visible in the tree (still locked without access).
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-sm text-[color:var(--tide-deep)] hover:bg-[color:var(--tide-deep)]/8">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={alwaysAccess}
                    onChange={(e) => setAlwaysAccess(e.target.checked)}
                  />
                  <span>
                    Always viewable
                    <span className="mt-0.5 block text-[11px] font-normal text-[color:var(--tide-deep)]/55">
                      Anyone can view this folder. Create, edit, and claim still need a role.
                    </span>
                  </span>
                </label>
              </div>

              {error ? (
                <p className="text-xs text-[color:var(--tide-coral)]">{error}</p>
              ) : null}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  disabled={pending}
                  className="tide-btn-secondary !px-2.5 !py-1 text-xs disabled:opacity-50"
                  onClick={saveAccess}
                >
                  {pending ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className="text-xs text-[color:var(--tide-deep)]/55"
                  onClick={() => setPanel("menu")}
                >
                  Back
                </button>
              </div>
            </div>
          ) : null}
        </MenuSurface>
      )}
    </div>
  );
}
