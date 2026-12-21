export const FOLDER_PREVIEW_COOKIE = "rowgon_folder_preview";

export function parseFolderPreviewCookie(
  value: string | undefined,
  workspaceId: string,
): string | null {
  if (!value) return null;
  const split = value.indexOf(":");
  if (split <= 0) return null;
  const cookieWorkspace = value.slice(0, split);
  const memberUserId = value.slice(split + 1);
  if (cookieWorkspace !== workspaceId || !memberUserId) return null;
  return memberUserId;
}
