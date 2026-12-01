"use client";

import { useState, useTransition } from "react";
import { splitFoldersAction } from "@/app/actions/plan-remainder";

export function SplitFoldersForm({
  workspaceId,
  folders,
}: {
  workspaceId: string;
  folders: { id: string; name: string; folderCount: number; taskCount: number }[];
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await splitFoldersAction(null, formData);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Split.");
    });
  }

  if (folders.length === 0) {
    return <p className="text-sm text-[#0A3D45]/60">This workspace has no top-level folders.</p>;
  }

  return (
    <form action={submit} className="space-y-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <ul className="space-y-2">
        {folders.map((folder) => (
          <li key={folder.id} className="tide-panel p-4 text-sm text-[#0A3D45]">
            <label className="flex items-start gap-3">
              <input type="checkbox" name="folderId" value={folder.id} className="mt-1" />
              <span>
                <span className="font-semibold">{folder.name}</span>
                <span className="block text-[#0A3D45]/60">
                  {folder.folderCount} folder{folder.folderCount === 1 ? "" : "s"} · {folder.taskCount} task{folder.taskCount === 1 ? "" : "s"}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <button type="submit" className="tide-btn-primary text-sm" disabled={pending}>
        Split selected folders
      </button>
      {error ? <p className="text-sm text-[#E85D4C]">{error}</p> : null}
      {message ? <p className="text-sm text-[#0A3D45]">{message}</p> : null}
    </form>
  );
}
