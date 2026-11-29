"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setQuickSettingAction } from "@/app/actions/quick-settings";
import { AppLink } from "@/app/components/app-link";
import { PageInfoTip } from "@/app/components/page-info-tip";
import { SETTINGS_RETURN_KEY, type QuickSettingId } from "@/lib/quick-settings";

export function CloseSettingsButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="text-sm font-semibold text-[color:var(--tide-deep)] underline-offset-2 hover:underline"
      onClick={() => {
        const href =
          window.sessionStorage.getItem(SETTINGS_RETURN_KEY) || "/app";
        router.push(href);
      }}
    >
      Close Settings
    </button>
  );
}

export function SettingsChrome({
  title,
  info,
  showBack = false,
  quickSetting,
  children,
}: {
  title: string;
  info?: string;
  showBack?: boolean;
  quickSetting?: { id: QuickSettingId; checked: boolean };
  children: React.ReactNode;
}) {
  return (
    <main className="mx-auto max-w-lg px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {showBack ? (
          <AppLink
            href="/app/settings"
            className="text-sm font-semibold text-[color:var(--tide-deep)] underline-offset-2 hover:underline"
            compactPending
          >
            ← Back to Settings
          </AppLink>
        ) : (
          <span />
        )}
        <CloseSettingsButton />
      </div>
      <h1 className="mt-4 flex items-center gap-2 font-[family-name:var(--font-display)] text-3xl text-[color:var(--tide-deep)]">
        {title}
        {info ? <PageInfoTip text={info} /> : null}
      </h1>
      {quickSetting ? (
        <QuickSettingToggle id={quickSetting.id} checked={quickSetting.checked} />
      ) : null}
      <div className="mt-8">{children}</div>
    </main>
  );
}

export function QuickSettingToggle({
  id,
  checked,
}: {
  id: QuickSettingId;
  checked: boolean;
}) {
  const [on, setOn] = useState(checked);
  const [pending, startTransition] = useTransition();

  return (
    <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-[color:var(--tide-deep)]">
      <input
        type="checkbox"
        className="h-4 w-4"
        checked={on}
        disabled={pending}
        onChange={(event) => {
          const next = event.target.checked;
          setOn(next);
          startTransition(async () => {
            const result = await setQuickSettingAction(id, next);
            if (!result.ok) setOn(!next);
          });
        }}
      />
      <span>Show in Quick Settings</span>
    </label>
  );
}
