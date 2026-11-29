"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { isSettingsArea, SETTINGS_RETURN_KEY } from "@/lib/quick-settings";

/** Remember the last non-settings page so Close Settings can return there. */
export function SettingsReturnMemory() {
  const pathname = usePathname() || "/app";
  const search = useSearchParams();

  useEffect(() => {
    if (isSettingsArea(pathname)) return;
    const query = search?.toString();
    const href = query ? `${pathname}?${query}` : pathname;
    window.sessionStorage.setItem(SETTINGS_RETURN_KEY, href);
  }, [pathname, search]);

  return null;
}
