export type ApprovalMemberStamp = {
  userId: string;
  membershipId: string;
  mustSendApproval: boolean;
};

export function selectedFromMembers(members: ApprovalMemberStamp[]) {
  return new Set(
    members.filter((member) => member.mustSendApproval).map((member) => member.userId),
  );
}

export function dirtyAgainst(
  current: Set<string>,
  baseline: Set<string>,
  memberIds: Iterable<string>,
) {
  const next = new Set<string>();
  const ids = new Set([...current, ...baseline, ...memberIds]);
  for (const userId of ids) {
    if (current.has(userId) !== baseline.has(userId)) next.add(userId);
  }
  return next;
}

/** Keep local dirty toggles when server props change mid-save. */
export function absorbServerMembers(opts: {
  current: Set<string>;
  previousBaseline: Set<string>;
  members: ApprovalMemberStamp[];
  previousMembers?: ApprovalMemberStamp[];
}) {
  const nextServer = selectedFromMembers(opts.members);
  const next = new Set(nextServer);
  const previousDirty = dirtyAgainst(
    opts.current,
    opts.previousBaseline,
    opts.members.map((member) => member.userId),
  );
  for (const userId of previousDirty) {
    const live = opts.members.find((member) => member.userId === userId);
    if (!live) continue;
    const prior = opts.previousMembers?.find((member) => member.userId === userId);
    if (prior && prior.membershipId !== live.membershipId) continue;
    if (opts.current.has(userId)) next.add(userId);
    else next.delete(userId);
  }
  return { nextServer, nextSelected: next };
}

export function sameMemberConflict(opts: {
  current: Set<string>;
  previousBaseline: Set<string>;
  members: ApprovalMemberStamp[];
}) {
  const dirty = dirtyAgainst(
    opts.current,
    opts.previousBaseline,
    opts.members.map((member) => member.userId),
  );
  const nextServer = selectedFromMembers(opts.members);
  for (const userId of dirty) {
    if (opts.previousBaseline.has(userId) !== nextServer.has(userId)) {
      return userId;
    }
  }
  return null;
}
