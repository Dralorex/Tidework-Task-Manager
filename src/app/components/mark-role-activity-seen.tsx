"use client";

import { useEffect } from "react";
import { markRoleActivitySeenAction } from "@/app/actions/roles";

/** Marks role activity as seen when the user opens a matching folder. */
export function MarkRoleActivitySeen({
  workspaceId,
  folderId,
}: {
  workspaceId: string;
  folderId: string;
}) {
  useEffect(() => {
    if (!folderId) return;
    const fd = new FormData();
    fd.set("workspaceId", workspaceId);
    fd.set("folderId", folderId);
    void markRoleActivitySeenAction(null, fd);
  }, [workspaceId, folderId]);

  return null;
}
