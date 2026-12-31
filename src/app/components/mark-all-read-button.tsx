"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { markAllNotificationsReadAction } from "@/app/actions/notifications";

export function MarkAllReadButton({ hasUnread }: { hasUnread: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState(false);

  return (
    <button
      type="button"
      disabled={pending || done || !hasUnread}
      className="tide-btn-secondary text-sm disabled:opacity-60"
      onClick={() => {
        startTransition(() => {
          void markAllNotificationsReadAction().then((result) => {
            if (!result?.ok) return;
            setDone(true);
            router.refresh();
          });
        });
      }}
    >
      {done ? "All read" : pending ? "Marking…" : "Mark all read"}
    </button>
  );
}
