import { createHmac, timingSafeEqual } from "node:crypto";

export const FOLDER_PREVIEW_COOKIE = "rowgon_folder_preview";

/** Private tags always belong to the signed-in viewer, including during preview. */
export function privateTagsOwnerId(viewerUserId: string) {
  return viewerUserId;
}

export function privateTagWhere(workspaceId: string, viewerUserId: string) {
  return {
    workspaceId,
    isPublic: false,
    creatorId: privateTagsOwnerId(viewerUserId),
  };
}

export function previewTargetIsCurrentMember(opts: {
  membershipFound: boolean;
  deletedAt: Date | string | null | undefined;
}) {
  return opts.membershipFound && !opts.deletedAt;
}

function previewSignature(
  workspaceId: string,
  memberUserId: string,
  sessionToken: string,
) {
  return createHmac("sha256", sessionToken)
    .update(`${workspaceId}:${memberUserId}`)
    .digest("base64url");
}

export function signFolderPreviewCookie(
  workspaceId: string,
  memberUserId: string,
  sessionToken: string,
) {
  return `${workspaceId}:${memberUserId}:${previewSignature(workspaceId, memberUserId, sessionToken)}`;
}

export function parseFolderPreviewCookie(
  value: string | undefined,
  workspaceId: string,
  sessionToken: string | undefined,
): string | null {
  if (!value || !sessionToken) return null;
  const lastSplit = value.lastIndexOf(":");
  if (lastSplit <= 0) return null;
  const payload = value.slice(0, lastSplit);
  const signature = value.slice(lastSplit + 1);
  const split = payload.indexOf(":");
  if (split <= 0) return null;
  const cookieWorkspace = payload.slice(0, split);
  const memberUserId = payload.slice(split + 1);
  if (cookieWorkspace !== workspaceId || !memberUserId || !signature) return null;
  const expected = previewSignature(workspaceId, memberUserId, sessionToken);
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return null;
  }
  return memberUserId;
}

export function resolveFolderPreviewTarget(opts: {
  queryPreviewAs?: string | null;
  cookieValue?: string;
  workspaceId: string;
  sessionToken: string | undefined;
  viewerCanManagePeople: boolean;
}): string | null {
  if (!opts.viewerCanManagePeople) return null;
  const fromQuery = opts.queryPreviewAs?.trim();
  if (fromQuery) return fromQuery;
  return parseFolderPreviewCookie(
    opts.cookieValue,
    opts.workspaceId,
    opts.sessionToken,
  );
}
