export const FOLDER_PREVIEW_COOKIE = "rowgon_folder_preview";

/** Preview may change folder visibility only. Private tags, inbox, and read state stay with the admin. */
export function previewPrivateDataUserId(adminUserId: string) {
  return adminUserId;
}

export function previewTargetIsCurrentMember(opts: {
  membershipFound: boolean;
  deletedAt: Date | string | null | undefined;
}) {
  return opts.membershipFound && !opts.deletedAt;
}

/** Preview never shows the previewed member’s private tags. */
export function previewVisiblePrivateTags<T extends { creatorId: string }>(opts: {
  tags: T[];
  adminUserId: string;
  previewMemberId: string;
}): T[] {
  const ownerId = previewPrivateDataUserId(opts.adminUserId);
  return opts.tags.filter(
    (tag) => tag.creatorId === ownerId && tag.creatorId !== opts.previewMemberId,
  );
}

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
