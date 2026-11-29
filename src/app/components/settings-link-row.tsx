"use client";

import { useState, useTransition } from "react";
import { setQuickSettingAction } from "@/app/actions/quick-settings";
import { AppLink } from "@/app/components/app-link";
import type { QuickSettingId } from "@/lib/quick-settings";

export function SettingsLinkRow({
  id,
  label,
  href,
  checked,
}: {
  id: QuickSettingId;
  label: string;
  href: string;
  checked: boolean;
}) {
  const [on, setOn] = useState(checked);
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex items-center gap-3 rounded-xl border border-[color:var(--tide-deep)]/10 px-3 py-3">
      <AppLink
        href={href}
        className="min-w-0 flex-1 font-semibold text-[color:var(--tide-deep)] underline-offset-2 hover:underline"
        compactPending
      >
        {label}
      </AppLink>
      <label className="flex shrink-0 items-center gap-2 text-xs text-[color:var(--tide-deep)]/70">
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={on}
          disabled={pending}
          aria-label={`Show ${label} in Quick Settings`}
          onChange={(event) => {
            const next = event.target.checked;
            setOn(next);
            startTransition(async () => {
              const result = await setQuickSettingAction(id, next);
              if (!result.ok) setOn(!next);
            });
          }}
        />
        Quick
      </label>
    </div>
  );
}
