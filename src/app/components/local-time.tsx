"use client";

import { formatInstant } from "@/lib/calendar-date";

export function LocalTime({
  value,
  timeZone,
  style = "alert",
}: {
  value: Date | string;
  timeZone?: string;
  style?: "alert" | "history";
}) {
  const zone =
    timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return <>{formatInstant(value, zone, style)}</>;
}
