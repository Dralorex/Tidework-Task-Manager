"use client";

import { useState, useTransition } from "react";
import {
  deleteCompletedHistoryAction,
  deleteCompletedTasksAction,
  undoBatchAction,
} from "@/app/actions/plan-remainder";

export function CompletedDeletePanel({
  workspaceId,
  folderId,
  scopeLabel,
  completedCount,
  undos,
}: {
  workspaceId: string;
  folderId: string | null;
  scopeLabel: string;
  completedCount: number;
  undos: { id: string; label: string; expiresAt: string }[];
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: typeof deleteCompletedHistoryAction) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      if (folderId) fd.set("folderId", folderId);
      const result = await action(null, fd);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Done.");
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

  return (
    <div className="space-y-6">
      <section className="tide-panel space-y-3 p-5">
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
          Delete history
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          Removes the activity log on {completedCount} completed tasks {scopeLabel}. The tasks stay in Completed.
        </p>
        <button
          type="button"
          className="tide-btn-secondary text-sm"
          disabled={pending || completedCount === 0}
          onClick={() => run(deleteCompletedHistoryAction)}
        >
          Delete history
        </button>
      </section>
      <section className="tide-panel space-y-3 p-5">
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
          Delete whole tasks
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          Removes those completed tasks {scopeLabel}. They stay recoverable for 3 days, then they are gone.
        </p>
        <button
          type="button"
          className="tide-btn-primary text-sm"
          disabled={pending || completedCount === 0}
          onClick={() => run(deleteCompletedTasksAction)}
        >
          Delete completed tasks
        </button>
      </section>
      {error ? (
        <p className="text-sm text-[#E85D4C]" role="alert">
          {error}
        </p>
      ) : null}
      {message ? <p className="text-sm text-[#0A3D45]">{message}</p> : null}
      {undos.length > 0 ? (
        <section className="space-y-2">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            Undo
          </h2>
          <ul className="space-y-2">
            {undos.map((batch) => (
              <li key={batch.id} className="tide-panel flex items-center justify-between gap-3 p-4 text-sm">
                <span>
                  {batch.label}
                  <span className="block text-[#0A3D45]/55">
                    Until {new Date(batch.expiresAt).toLocaleString("en-US", { timeZone: "America/Denver" })} MT
                  </span>
                </span>
                <button
                  type="button"
                  className="tide-btn-secondary text-sm"
                  disabled={pending}
                  onClick={() => undo(batch.id)}
                >
                  Undo
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
