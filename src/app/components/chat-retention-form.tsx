"use client";

import { useState, useTransition } from "react";
import {
  previewRetentionAction,
  saveRetentionAction,
} from "@/app/actions/plan-remainder";
import {
  CHAT_RETENTION_OPTIONS,
  type ChatRetentionId,
} from "@/lib/chat-retention-options";

export function ChatRetentionForm({
  workspaceId,
  current,
}: {
  workspaceId: string;
  current: ChatRetentionId;
}) {
  const [retention, setRetention] = useState<ChatRetentionId>(current);
  const [count, setCount] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function review() {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await previewRetentionAction({ workspaceId, retention });
      if (!result.ok) setError(result.error);
      else setCount(result.count);
    });
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("retention", retention);
      const result = await saveRetentionAction(null, fd);
      if (!result.ok) setError(result.error);
      else setMessage(result.message ?? "Saved.");
    });
  }

  return (
    <div className="tide-panel space-y-4 p-5">
      <label className="block text-sm text-[#0A3D45]">
        Keep messages for
        <select
          value={retention}
          onChange={(event) => {
            setRetention(event.target.value as ChatRetentionId);
            setCount(null);
          }}
          className="tide-input mt-1 w-full"
        >
          {CHAT_RETENTION_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="tide-btn-secondary text-sm" disabled={pending} onClick={review}>
        Count messages
      </button>
      {count != null ? (
        <p className="text-sm text-[#0A3D45]">
          {retention === "manual"
            ? "Manual keeps every message. Nothing is swept."
            : `${count} message${count === 1 ? "" : "s"}, including side chats, would be removed. Confirm to save this. The daily sweep cannot be undone.`}
        </p>
      ) : null}
      <button
        type="button"
        className="tide-btn-primary text-sm"
        disabled={pending || count == null}
        onClick={save}
      >
        Save retention
      </button>
      {error ? <p className="text-sm text-[#E85D4C]">{error}</p> : null}
      {message ? <p className="text-sm text-[#0A3D45]">{message}</p> : null}
    </div>
  );
}
