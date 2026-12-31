"use client";

import { useState } from "react";
import { InlineActionForm } from "@/app/components/forms";
import { ChatSidebarSection } from "@/app/components/chat-sidebar-section";
import { createGroupChatAction } from "@/app/actions/social";
import {
  groupChatCreateBlocked,
  groupChatLimitMessage,
} from "@/lib/workspace-group-membership";

type WorkspaceOption = {
  id: string;
  name: string;
  groupChatCount: number;
  maxGroupChats: number | null;
};

/** Create a workspace group. Every current workspace member is included. */
export function CreateWorkspaceGroupForm({
  workspaces,
}: {
  workspaces: WorkspaceOption[];
}) {
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "");
  const selected =
    workspaces.find((workspace) => workspace.id === workspaceId) ?? workspaces[0];
  const blocked = selected
    ? groupChatCreateBlocked(selected.groupChatCount, selected.maxGroupChats)
    : false;
  const limitMessage = selected
    ? groupChatLimitMessage(selected.maxGroupChats)
    : null;

  if (workspaces.length === 0) return null;

  return (
    <ChatSidebarSection
      title="New workspace group (Admin+)"
      description="Every current workspace member is included. People who join later get access automatically."
    >
      {blocked && limitMessage ? (
        <div className="flex flex-col gap-2">
          <select
            name="workspaceId"
            className="tide-input text-sm"
            value={workspaceId}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>
          <p className="text-sm text-[color:var(--tide-deep)]/75">{limitMessage}</p>
          <button
            type="button"
            disabled
            className="tide-btn-secondary text-sm opacity-50"
          >
            Create workspace group
          </button>
        </div>
      ) : (
        <InlineActionForm
          className="flex flex-col gap-2"
          action={createGroupChatAction}
          submitLabel="Create workspace group"
        >
          <select
            name="workspaceId"
            className="tide-input text-sm"
            required
            value={workspaceId}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>
          <input
            name="name"
            required
            placeholder="Group name"
            className="tide-input text-sm"
          />
        </InlineActionForm>
      )}
    </ChatSidebarSection>
  );
}
