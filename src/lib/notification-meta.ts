/**
 * A notification's stored data, field by field. Anything of the wrong type is
 * left out and marks the whole record malformed, so no screen acts on it or
 * shows the alert's stored words.
 */
const ID_FIELDS = [
  "token",
  "inviteId",
  "workspaceId",
  "folderId",
  "taskId",
  "friendshipId",
  "requestId",
  "groupId",
  "fromUserId",
  "viewerId",
  "subjectId",
] as const;

export type NotifMeta = Partial<Record<(typeof ID_FIELDS)[number], string>> & {
  kind?: "friend" | "workspace";
};

export function readNotifMeta(meta: string | null): {
  fields: NotifMeta;
  malformed: boolean;
  /** A task id was stored, readable or not. */
  hasTaskKey: boolean;
} {
  const fields: NotifMeta = {};
  if (meta == null) return { fields, malformed: false, hasTaskKey: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(meta);
  } catch {
    return { fields, malformed: true, hasTaskKey: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { fields, malformed: true, hasTaskKey: false };
  }
  const raw = parsed as Record<string, unknown>;
  const hasTaskKey = Object.prototype.hasOwnProperty.call(raw, "taskId");
  let malformed = false;
  for (const key of ID_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    if (typeof value === "string" && value) fields[key] = value;
    // Writers store null for "none" (a task outside any folder), never for a task.
    else if (value !== null || key === "taskId") malformed = true;
  }
  if (raw.kind === "friend" || raw.kind === "workspace") fields.kind = raw.kind;
  else if (raw.kind != null) malformed = true;
  return { fields, malformed, hasTaskKey };
}
