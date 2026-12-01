"use client";

import { useState, useTransition } from "react";
import {
  deleteWorkspaceByNameAction,
  nestWorkspaceAction,
  undoBatchAction,
} from "@/app/actions/plan-remainder";
import { applyWorkspaceBillingAction } from "@/app/actions/billing";

export function CombineWorkspacesForm({
  currentId,
  nextPlan,
  seats,
  workspaces,
  undos,
}: {
  currentId: string;
  nextPlan: string;
  seats: string;
  workspaces: { id: string; name: string; folderCount: number; taskCount: number }[];
  undos: { id: string; label: string; expiresAt: string }[];
}) {
  const [shellId, setShellId] = useState(currentId);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function nest(sourceId: string) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("shellId", shellId);
      fd.set("sourceId", sourceId);
      const result = await nestWorkspaceAction(null, fd);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Nested.");
    });
  }

  function remove(workspaceId: string, typedName: string) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("typedName", typedName);
      const result = await deleteWorkspaceByNameAction(null, fd);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Scheduled.");
    });
  }

  function undo(id: string) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("undoId", id);
      const result = await undoBatchAction(null, fd);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Undone.");
    });
  }

  function finish() {
    if (!nextPlan) return;
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", shellId);
      fd.set("plan", nextPlan);
      fd.set("seats", seats);
      fd.set("combineDone", "1");
      const result = await applyWorkspaceBillingAction(null, fd);
      if (!result.ok) setError(result.error);
      else if (result.url) window.location.href = result.url;
      else setMessage(result.message ?? "Plan updated.");
    });
  }

  return (
    <div className="space-y-6">
      <label className="block text-sm text-[#0A3D45]">
        Workspace that stays
        <select
          value={shellId}
          onChange={(event) => setShellId(event.target.value)}
          className="tide-input mt-1 w-full"
        >
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id}>
              {workspace.name}
            </option>
          ))}
        </select>
      </label>
      <ul className="space-y-3">
        {workspaces.map((workspace) => (
          <li key={workspace.id} className="tide-panel space-y-3 p-4 text-sm text-[#0A3D45]">
            <p className="font-semibold">{workspace.name}</p>
            <p className="text-[#0A3D45]/60">
              {workspace.folderCount} folders · {workspace.taskCount} tasks
            </p>
            {workspace.id === shellId ? (
              <p className="text-[#0A3D45]/70">This is the workspace that stays.</p>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  className="tide-btn-secondary text-sm"
                  disabled={pending}
                  onClick={() => nest(workspace.id)}
                >
                  Nest into the workspace that stays
                </button>
                <DeleteByName
                  name={workspace.name}
                  disabled={pending}
                  onDelete={(typed) => remove(workspace.id, typed)}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {workspaces.length <= 1 ? (
        <p className="text-sm text-[#0A3D45]/60">
          This Enterprise group has one workspace, so there is nothing to combine.
        </p>
      ) : null}
      {nextPlan ? (
        <button type="button" className="tide-btn-primary text-sm" disabled={pending} onClick={finish}>
          Switch the remaining workspace to {nextPlan === "BUSINESS" ? "Business" : "Team"}
        </button>
      ) : null}
      {error ? <p className="text-sm text-[#E85D4C]">{error}</p> : null}
      {message ? <p className="text-sm text-[#0A3D45]">{message}</p> : null}
      {undos.length > 0 ? (
        <ul className="space-y-2">
          {undos.map((batch) => (
            <li key={batch.id} className="flex items-center justify-between gap-3 text-sm">
              <span>{batch.label}</span>
              <button type="button" className="tide-btn-secondary text-sm" disabled={pending} onClick={() => undo(batch.id)}>
                Undo
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function DeleteByName({
  name,
  disabled,
  onDelete,
}: {
  name: string;
  disabled: boolean;
  onDelete: (typed: string) => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <div className="flex flex-wrap gap-2">
      <input
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        placeholder={`Type “${name}” to delete`}
        className="tide-input min-w-[14rem] flex-1"
        aria-label={`Type ${name} to delete`}
      />
      <button
        type="button"
        className="tide-btn-secondary text-sm"
        disabled={disabled || typed.trim() !== name}
        onClick={() => onDelete(typed)}
      >
        Delete workspace
      </button>
    </div>
  );
}
