"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { createSideChatAction } from "@/app/actions/plan-remainder";

export function SideChatBar({
  parentGroupId,
  sideChats,
  folders,
  canCreate,
}: {
  parentGroupId: string;
  sideChats: { id: string; name: string }[];
  folders: { id: string; name: string }[];
  canCreate: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function create(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await createSideChatAction(null, formData);
      if (result && !result.ok) setError(result.error);
    });
  }

  return (
    <div className="mt-3 space-y-2">
      {sideChats.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {sideChats.map((chat) => (
            <li key={chat.id}>
              <Link
                href={`/app/chat?tab=workspace-groups&group=${chat.id}`}
                className="inline-flex rounded-full bg-[#0A3D45]/10 px-3 py-1 text-sm text-[#0A3D45] hover:bg-[#0A3D45]/15"
              >
                {chat.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {canCreate ? (
        open ? (
          <form action={create} className="flex flex-wrap gap-2">
            <input type="hidden" name="parentGroupId" value={parentGroupId} />
            <input name="name" required placeholder="Side chat name" className="tide-input min-w-[10rem]" />
            <select name="folderId" className="tide-input" aria-label="Folder roles">
              <option value="">Everyone in the group</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <button type="submit" className="tide-btn-secondary text-sm" disabled={pending}>
              Add side chat
            </button>
          </form>
        ) : (
          <button type="button" className="text-sm text-[#0A3D45]/70 underline underline-offset-2" onClick={() => setOpen(true)}>
            Add a side chat
          </button>
        )
      ) : null}
      {error ? <p className="text-sm text-[#E85D4C]">{error}</p> : null}
    </div>
  );
}
