import { dateOnlyKey } from "@/lib/calendar-date";

export type DigestDueBucket = "overdue" | "dueSoon" | "claimedOpen" | "none";

/** Classify one assigned task against the user's local calendar day. */
export function digestDueBucket(
  dueDate: Date | string | null,
  status: string,
  todayKey: string,
  weekEndKey: string,
): DigestDueBucket {
  const dueKey = dueDate ? dateOnlyKey(dueDate) : null;
  if (dueKey && dueKey < todayKey) return "overdue";
  if (dueKey && dueKey <= weekEndKey) return "dueSoon";
  if (status === "CLAIMED" || status === "OPEN") return "claimedOpen";
  return "none";
}
