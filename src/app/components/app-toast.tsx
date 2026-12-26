"use client";

import { useEffect, useState } from "react";

export const APP_TOAST_EVENT = "rowgon-toast";

export type AppToastDetail = {
  message: string;
  kind?: "success" | "error";
};

export function showAppToast(
  message: string,
  kind: "success" | "error" = "success",
) {
  if (typeof window === "undefined" || !message.trim()) return;
  window.dispatchEvent(
    new CustomEvent<AppToastDetail>(APP_TOAST_EVENT, {
      detail: { message, kind },
    }),
  );
}

export function AppToastHost() {
  const [toast, setToast] = useState<AppToastDetail | null>(null);

  useEffect(() => {
    function onToast(event: Event) {
      const detail = (event as CustomEvent<AppToastDetail>).detail;
      if (!detail?.message) return;
      setToast(detail);
    }
    window.addEventListener(APP_TOAST_EVENT, onToast);
    return () => window.removeEventListener(APP_TOAST_EVENT, onToast);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (!toast) return null;

  return (
    <div
      role="status"
      className={`fixed bottom-4 left-1/2 z-[230] w-[min(24rem,calc(100%-2rem))] -translate-x-1/2 rounded-xl border px-4 py-3 text-sm shadow-lg ${
        toast.kind === "error"
          ? "border-[#E85D4C]/30 bg-[#fff6f4] text-[#9b2f22]"
          : "border-[color:var(--panel-border)] bg-[color:var(--menu-bg)] text-[#0A3D45]"
      }`}
    >
      {toast.message}
    </div>
  );
}
