"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { saveTimeZoneAction } from "@/app/actions/timezone";

/** Remember the browser timezone so server alerts and the digest use the local day. */
export function TimezoneSync() {
  const router = useRouter();
  useEffect(() => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timeZone) return;
    void saveTimeZoneAction(timeZone).then((result) => {
      if (result?.ok && result.changed) router.refresh();
    });
  }, [router]);
  return null;
}
