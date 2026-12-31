/** Who to add or drop so a workspace group matches the current workspace roster. */
export function workspaceGroupMemberDelta(
  workspaceUserIds: readonly string[],
  chatUserIds: readonly string[],
) {
  const workspace = new Set(workspaceUserIds);
  const chat = new Set(chatUserIds);
  return {
    toAdd: [...workspace].filter((userId) => !chat.has(userId)),
    toRemove: [...chat].filter((userId) => !workspace.has(userId)),
  };
}

export function groupChatLimitMessage(maxGroupChats: number | null) {
  if (maxGroupChats == null) return null;
  return `Free workspaces include ${maxGroupChats} group chat. Upgrade this workspace for unlimited group chats.`;
}

export function groupChatCreateBlocked(
  groupChatCount: number,
  maxGroupChats: number | null,
) {
  return maxGroupChats != null && groupChatCount >= maxGroupChats;
}
