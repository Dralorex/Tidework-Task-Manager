import { format } from "date-fns";
import { PageInfoTip } from "@/app/components/page-info-tip";
import { AppLink } from "@/app/components/app-link";
import { InlineActionForm } from "@/app/components/forms";
import { ChatMessageBody } from "@/app/components/chat-composer";
import { ChatPresencePanel } from "@/app/components/chat-presence-panel";
import { ChatRowMenu } from "@/app/components/chat-row-menu";
import { ChatThreadView } from "@/app/components/chat-thread-view";
import { MarkChatSeen } from "@/app/components/mark-chat-seen";
import { StartDmForm } from "@/app/components/start-dm-form";
import { CreateFriendGroupForm } from "@/app/components/create-friend-group-form";
import { CreateWorkspaceGroupForm } from "@/app/components/create-workspace-group-form";
import { SideChatBar } from "@/app/components/side-chat-bar";
import { respondDmRequestAction } from "@/app/actions/social";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canManagePeople } from "@/lib/permissions";
import { parseTaskLinkIds, toTaskOption } from "@/lib/task-links";
import {
  filterTasksByFolderView,
  loadMembershipFolderAccess,
} from "@/lib/folder-access";
import { syncSideChatMembers, userCanSeeSideChat } from "@/lib/side-chats";
import { syncWorkspaceGroupsForUser } from "@/lib/workspace-group-chats";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { personLabel, type UserLabel } from "@/lib/utils";

export const metadata = {
  title: "Chat",
  description: "Direct messages and group chats.",
};

type Tab = "hub" | "dms" | "groups" | "workspace-groups";

function dmDisplayName(
  members: { user: UserLabel & { id: string } }[],
  userId: string,
) {
  const other = members.find((m) => m.user.id !== userId)?.user;
  return other ? personLabel(other) : "Direct message";
}

function snippet(body: string | undefined) {
  if (!body) return "No messages yet";
  const trimmed = body.trim();
  return trimmed.length > 72 ? `${trimmed.slice(0, 72)}…` : trimmed;
}

function isChatTab(value: string | undefined): value is Exclude<Tab, "hub"> {
  return value === "dms" || value === "groups" || value === "workspace-groups";
}

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string; tab?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const userId = user.id;

  await syncWorkspaceGroupsForUser(userId);

  if (sp.group) {
    await syncSideChatMembers(sp.group);
    const kids = await prisma.chatGroup.findMany({
      where: { parentGroupId: sp.group, isSideChat: true },
      select: { id: true },
    });
    for (const kid of kids) await syncSideChatMembers(kid.id);
  }

  const tabParam = isChatTab(sp.tab) ? sp.tab : null;
  const groupId = sp.group ?? null;

  let tab: Tab = "hub";

  const userLabelSelect = {
    id: true,
    username: true,
    nickname: true,
    deletedAt: true,
    deletedUsername: true,
  } as const;

  const memberships = await prisma.chatMember.findMany({
    where: { userId },
    include: {
      group: {
        include: {
          members: { include: { user: { select: userLabelSelect } } },
          messages: {
            orderBy: { createdAt: "desc" },
            take: 1,
            include: {
              sender: { select: userLabelSelect },
            },
          },
        },
      },
    },
  });

  const groups = memberships.map((m) => m.group);

  function latestMessageAt(g: (typeof groups)[number]) {
    return g.messages[0]?.createdAt?.getTime() ?? 0;
  }

  function dmOtherIsDeleted(g: (typeof groups)[number]) {
    const other = g.members.find((m) => m.user.id !== userId)?.user;
    return Boolean(other?.deletedAt);
  }

  function dmIsClosed(g: (typeof groups)[number]) {
    return Boolean(g.closedAt);
  }

  const dms = groups
    .filter((g) => g.isDirect)
    .sort((a, b) => {
      // Active → closed → deleted-account partner (bottom).
      const aBucket = dmOtherIsDeleted(a) ? 2 : dmIsClosed(a) ? 1 : 0;
      const bBucket = dmOtherIsDeleted(b) ? 2 : dmIsClosed(b) ? 1 : 0;
      if (aBucket !== bBucket) return aBucket - bBucket;
      return latestMessageAt(b) - latestMessageAt(a);
    });

  const friendGroups = groups
    .filter((g) => !g.isDirect && !g.workspaceId)
    .sort((a, b) => latestMessageAt(b) - latestMessageAt(a));

  const workspaceGroups = groups
    .filter((g) => !g.isDirect && Boolean(g.workspaceId) && !g.isSideChat)
    .sort((a, b) => latestMessageAt(b) - latestMessageAt(a));

  if (groupId && !tabParam) {
    const g = groups.find((x) => x.id === groupId);
    if (g?.isDirect) tab = "dms";
    else if (g?.workspaceId) tab = "workspace-groups";
    else tab = "groups";
  } else if (tabParam) {
    tab = tabParam;
  }

  const active =
    groupId && tab !== "hub"
      ? (groups.find((g) => g.id === groupId) ?? null)
      : null;

  const threadMessages = active
    ? await prisma.message.findMany({
        where: { groupId: active.id },
        orderBy: { createdAt: "asc" },
        take: 120,
        include: { sender: { select: userLabelSelect } },
      })
    : [];

  const myMembership = active
    ? await prisma.chatMember.findUnique({
        where: { groupId_userId: { groupId: active.id, userId } },
      })
    : null;

  const mentionOptions = active
    ? [
        ...(!active.isDirect
          ? ([
              { kind: "everyone" as const, label: "@everyone", insert: "@everyone " },
            ] as const)
          : []),
        ...(active.workspaceId
          ? (["OWNER", "ADMIN", "EDITOR", "MEMBER"] as const).map((role) => ({
              kind: "role" as const,
              label: `@${role.charAt(0)}${role.slice(1).toLowerCase()}`,
              insert: `@${role.charAt(0)}${role.slice(1).toLowerCase()} `,
            }))
          : []),
        ...active.members
          .filter((m) => m.userId !== userId && !m.user.deletedAt)
          .map((m) => ({
            kind: "user" as const,
            label: `@${m.user.username}`,
            insert: `@${m.user.username} `,
          })),
      ]
    : [];

  const activeMemberIds = active?.members.map((m) => m.user.id) ?? [];
  const workspaceMemberRoles =
    active?.workspaceId && activeMemberIds.length > 0
      ? await prisma.membership.findMany({
          where: {
            workspaceId: active.workspaceId,
            userId: { in: activeMemberIds },
          },
          select: {
            userId: true,
            role: true,
            customRoles: {
              select: { role: { select: { name: true } } },
              take: 2,
            },
          },
        })
      : [];
  const roleByUserId = new Map(
    workspaceMemberRoles.map((m) => {
      const custom = m.customRoles.map((c) => c.role.name).filter(Boolean);
      const base =
        m.role === "OWNER"
          ? "Owner"
          : m.role === "ADMIN"
            ? "Admin"
            : m.role === "EDITOR"
              ? "Editor"
              : "Member";
      return [
        m.userId,
        {
          roleKey: m.role,
          roleLabel: custom.length ? `${base} · ${custom.join(", ")}` : base,
        },
      ] as const;
    }),
  );

  const canElevatedMentions = active
    ? active.workspaceId
      ? Boolean(
          workspaceMemberRoles.find((m) => m.userId === userId) &&
            canManagePeople(
              workspaceMemberRoles.find((m) => m.userId === userId)!.role,
            ),
        )
      : true
    : false;

  const filteredMentionOptions = canElevatedMentions
    ? mentionOptions
    : mentionOptions.filter((o) => o.kind === "user");

  const workspaceIdsForTasks = [
    ...new Set(
      groups
        .map((g) => g.workspaceId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (active?.workspaceId) workspaceIdsForTasks.push(active.workspaceId);

  const linkedTaskIds = [
    ...new Set(threadMessages.flatMap((m) => parseTaskLinkIds(m.body))),
  ];

  const pickerWorkspaceIds = [...new Set(workspaceIdsForTasks)];
  const pickerMemberships =
    pickerWorkspaceIds.length === 0
      ? []
      : await prisma.membership.findMany({
          where: { userId, workspaceId: { in: pickerWorkspaceIds } },
          select: { id: true, workspaceId: true, role: true },
        });
  const pickerFolderIds = new Set<string>();
  await Promise.all(
    pickerMemberships.map(async (membership) => {
      const access = await loadMembershipFolderAccess({
        workspaceId: membership.workspaceId,
        membershipId: membership.id,
        membershipRole: membership.role,
      });
      for (const folderId of access.accessibleFolderIds) {
        pickerFolderIds.add(folderId);
      }
    }),
  );

  const tasksForPicker = await filterTasksByFolderView(
    userId,
    pickerFolderIds.size > 0
      ? await prisma.task.findMany({
          where: {
            workspaceId: { in: pickerWorkspaceIds },
            folderId: { in: [...pickerFolderIds] },
            deletedAt: null,
          },
          include: { workspace: { select: { name: true } }, folder: true },
          orderBy: { updatedAt: "desc" },
          take: 80,
        })
      : [],
  );

  const linkedTasks = await filterTasksByFolderView(
    userId,
    linkedTaskIds.length > 0
      ? await prisma.task.findMany({
          where: { id: { in: linkedTaskIds }, deletedAt: null },
          include: { workspace: { select: { name: true } }, folder: true },
        })
      : [],
  );

  const taskOptions = tasksForPicker.map(toTaskOption);
  const taskMap = Object.fromEntries(
    [...tasksForPicker, ...linkedTasks].map((t) => [
      t.id,
      {
        id: t.id,
        name: t.name,
        href: `/app/w/${t.workspaceId}?folder=${t.folderId}`,
      },
    ]),
  );

  const [
    unreadByGroup,
    dmRequests,
    adminWorkspaces,
    allWorkspaces,
    acceptedFriendships,
  ] = await Promise.all([
    prisma.notification.findMany({
      where: {
        userId: user.id,
        type: { in: ["CHAT_MESSAGE", "CHAT_MENTION"] },
        read: false,
      },
      select: { meta: true },
    }),
    prisma.dmRequest.findMany({
      where: { toUserId: user.id, status: "PENDING" },
      include: { fromUser: { select: userLabelSelect } },
    }),
    prisma.membership.findMany({
      where: { userId: user.id, role: { in: ["OWNER", "ADMIN"] } },
      include: { workspace: { select: { id: true, name: true } } },
    }),
    prisma.membership.findMany({
      where: { userId: user.id },
      include: { workspace: { select: { id: true, name: true } } },
    }),
    prisma.friendship.findMany({
      where: {
        status: "ACCEPTED",
        OR: [{ requesterId: user.id }, { addresseeId: user.id }],
      },
      include: {
        requester: { select: userLabelSelect },
        addressee: { select: userLabelSelect },
      },
    }),
  ]);

  const unreadCounts = new Map<string, number>();
  for (const n of unreadByGroup) {
    if (!n.meta) continue;
    try {
      const meta = JSON.parse(n.meta) as { groupId?: string };
      if (meta.groupId) {
        unreadCounts.set(meta.groupId, (unreadCounts.get(meta.groupId) ?? 0) + 1);
      }
    } catch {
      /* ignore */
    }
  }

  const adminWorkspaceIds = new Set(adminWorkspaces.map((m) => m.workspaceId));
  const adminEntitlements = new Map(
    await Promise.all(
      [...adminWorkspaceIds].map(async (workspaceId) => {
        const ent = await getWorkspaceEntitlements(workspaceId);
        return [workspaceId, ent] as const;
      }),
    ),
  );

  const allWorkspaceIds = allWorkspaces.map((m) => m.workspaceId);
  const allWorkspaceMemberships =
    allWorkspaceIds.length > 0
      ? await prisma.membership.findMany({
          where: { workspaceId: { in: allWorkspaceIds } },
          include: { user: { select: userLabelSelect } },
        })
      : [];

  const membersByWorkspace: Record<
    string,
    { id: string; username: string; label: string }[]
  > = {};
  for (const row of allWorkspaceMemberships) {
    if (row.userId === userId || row.user.deletedAt) continue;
    const list = membersByWorkspace[row.workspaceId] ?? [];
    list.push({
      id: row.userId,
      username: row.user.username,
      label: personLabel(row.user),
    });
    membersByWorkspace[row.workspaceId] = list;
  }
  for (const wsId of Object.keys(membersByWorkspace)) {
    membersByWorkspace[wsId].sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
    );
  }

  const friendOptions = acceptedFriendships.map((row) => {
    const friend = row.requesterId === user.id ? row.addressee : row.requester;
    return {
      id: friend.id,
      username: friend.username,
      label: personLabel(friend),
    };
  });

  const peopleWithDmIds = dms
    .filter((g) => !g.closedAt)
    .map((g) => g.members.find((m) => m.user.id !== userId)?.user.id)
    .filter((id): id is string => Boolean(id));

  let friendGroupsUnread = 0;
  let workspaceGroupsUnread = 0;
  let dmsUnread = 0;
  for (const g of groups) {
    const n = unreadCounts.get(g.id) ?? 0;
    if (g.isDirect) dmsUnread += n;
    else if (g.workspaceId) workspaceGroupsUnread += n;
    else friendGroupsUnread += n;
  }
  dmsUnread += dmRequests.length;

  function canDeleteGroup(g: (typeof groups)[number]) {
    if (g.isDirect) return false;
    if (g.createdById === userId) return true;
    return Boolean(g.workspaceId && adminWorkspaceIds.has(g.workspaceId));
  }

  function listHref(kind: Exclude<Tab, "hub">) {
    return `/app/chat?tab=${kind}`;
  }

  function threadHref(kind: Exclude<Tab, "hub">, id: string) {
    return `/app/chat?tab=${kind}&group=${id}`;
  }

  function listKindForGroup(g: (typeof groups)[number]): Exclude<Tab, "hub"> {
    if (g.isDirect) return "dms";
    if (g.workspaceId) return "workspace-groups";
    return "groups";
  }

  const showPresencePanel = Boolean(active && !active.isDirect);
  const presenceMembers =
    active && showPresencePanel
      ? active.members.map((m) => {
          const role = roleByUserId.get(m.user.id);
          return {
            userId: m.user.id,
            username: m.user.username,
            label: personLabel(m.user),
            roleKey: role?.roleKey ?? null,
            roleLabel: role?.roleLabel ?? null,
          };
        })
      : [];

  const listItems =
    tab === "dms"
      ? dms
      : tab === "groups"
        ? friendGroups
        : tab === "workspace-groups"
          ? workspaceGroups
          : [];
  const listTitle =
    tab === "dms"
      ? "DMs"
      : tab === "groups"
        ? "Groups"
        : tab === "workspace-groups"
          ? "Workspace groups"
          : "";
  const listEmpty =
    tab === "dms"
      ? "No direct messages yet. Message someone from the sidebar."
      : tab === "groups"
        ? "No friend groups yet. Create one from the sidebar."
        : "No workspace groups yet.";

  const sideChatBlocked = active?.isSideChat
    ? !(await userCanSeeSideChat({ groupId: active.id, userId }))
    : false;
  const sideChats =
    active && !active.isSideChat
      ? groups
          .filter((group) => group.parentGroupId === active.id)
          .map((group) => ({ id: group.id, name: group.name }))
      : [];
  const sideChatFolders =
    active && active.workspaceId && !active.isDirect && !active.isSideChat
      ? await prisma.folder.findMany({
          where: { workspaceId: active.workspaceId, archivedAt: null },
          select: { id: true, parentId: true, name: true },
          orderBy: { name: "asc" },
        })
      : [];

  return (
    <main
      className={`mx-auto grid items-start gap-6 px-4 py-8 ${
        showPresencePanel
          ? "max-w-7xl lg:grid-cols-[240px_minmax(0,1fr)_13.5rem]"
          : "max-w-6xl lg:grid-cols-[280px_1fr]"
      }`}
    >
      <aside className="space-y-4 self-start">
        {dmRequests.length > 0 ? (
          <div className="tide-panel p-4">
            <h3 className="font-semibold text-[#0A3D45]">DM requests</h3>
            <ul className="mt-2 space-y-3 text-sm">
              {dmRequests.map((r) => (
                <li key={r.id}>
                  <p>
                    <span className="font-medium">{personLabel(r.fromUser)}</span>:{" "}
                    {r.firstMessage}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <InlineActionForm
                      action={respondDmRequestAction}
                      submitLabel="Accept"
                    >
                      <input type="hidden" name="requestId" value={r.id} />
                      <input type="hidden" name="accept" value="true" />
                    </InlineActionForm>
                    <InlineActionForm
                      action={respondDmRequestAction}
                      submitLabel="Decline"
                    >
                      <input type="hidden" name="requestId" value={r.id} />
                      <input type="hidden" name="accept" value="false" />
                    </InlineActionForm>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="tide-panel p-4">
          <StartDmForm
            friends={friendOptions}
            peopleWithDmIds={peopleWithDmIds}
            workspaces={allWorkspaces.map((m) => ({
              id: m.workspaceId,
              name: m.workspace.name,
            }))}
            membersByWorkspace={membersByWorkspace}
          />

          <CreateFriendGroupForm friends={friendOptions} />

          <CreateWorkspaceGroupForm
            workspaces={adminWorkspaces.map((m) => {
              const ent = adminEntitlements.get(m.workspaceId);
              return {
                id: m.workspaceId,
                name: m.workspace.name,
                groupChatCount: ent?.groupChatCount ?? 0,
                maxGroupChats: ent?.caps.maxGroupChats ?? null,
              };
            })}
          />
        </div>
      </aside>

      <section className="tide-panel flex h-[min(36rem,calc(100dvh-6rem))] min-h-[28rem] flex-col self-start overflow-hidden p-5">
        {tab === "hub" && !active ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <h1 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Chat
              <PageInfoTip text="Choose Groups, Workspace groups, or DMs to browse conversations." />
            </h1>
            <div className="mt-8 flex flex-col gap-3">
              <AppLink
                href={listHref("groups")}
                pending="sheen"
                className="group relative flex items-center justify-between rounded-lg border border-[#0A3D45]/12 bg-[#0A3D45]/[0.03] px-4 py-5 transition hover:border-[#0A3D45]/25 hover:bg-[#0A3D45]/[0.06]"
              >
                <div>
                  <p className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
                    Groups
                    {friendGroupsUnread > 0 ? (
                      <span className="rounded-full bg-[#E85D4C] px-1.5 text-[11px] font-semibold leading-5 text-white">
                        {friendGroupsUnread > 99 ? "99+" : friendGroupsUnread}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-sm text-[#0A3D45]/55">
                    {friendGroups.length} conversation
                    {friendGroups.length === 1 ? "" : "s"} with friends
                  </p>
                </div>
                <span className="text-[#0A3D45]/40 transition group-hover:text-[#0A3D45]">
                  →
                </span>
              </AppLink>
              <AppLink
                href={listHref("workspace-groups")}
                pending="sheen"
                className="group relative flex items-center justify-between rounded-lg border border-[#0A3D45]/12 bg-[#0A3D45]/[0.03] px-4 py-5 transition hover:border-[#0A3D45]/25 hover:bg-[#0A3D45]/[0.06]"
              >
                <div>
                  <p className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
                    Workspace groups
                    {workspaceGroupsUnread > 0 ? (
                      <span className="rounded-full bg-[#E85D4C] px-1.5 text-[11px] font-semibold leading-5 text-white">
                        {workspaceGroupsUnread > 99
                          ? "99+"
                          : workspaceGroupsUnread}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-sm text-[#0A3D45]/55">
                    {workspaceGroups.length} conversation
                    {workspaceGroups.length === 1 ? "" : "s"}
                  </p>
                </div>
                <span className="text-[#0A3D45]/40 transition group-hover:text-[#0A3D45]">
                  →
                </span>
              </AppLink>
              <AppLink
                href={listHref("dms")}
                pending="sheen"
                className="group relative flex items-center justify-between rounded-lg border border-[#0A3D45]/12 bg-[#0A3D45]/[0.03] px-4 py-5 transition hover:border-[#0A3D45]/25 hover:bg-[#0A3D45]/[0.06]"
              >
                <div>
                  <p className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
                    DMs
                    {dmsUnread > 0 ? (
                      <span className="rounded-full bg-[#E85D4C] px-1.5 text-[11px] font-semibold leading-5 text-white">
                        {dmsUnread > 99 ? "99+" : dmsUnread}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-sm text-[#0A3D45]/55">
                    {dms.length} conversation{dms.length === 1 ? "" : "s"}
                    {dmRequests.length > 0
                      ? ` · ${dmRequests.length} pending`
                      : ""}
                  </p>
                </div>
                <span className="text-[#0A3D45]/40 transition group-hover:text-[#0A3D45]">
                  →
                </span>
              </AppLink>
            </div>
          </div>
        ) : null}

        {(tab === "dms" || tab === "groups" || tab === "workspace-groups") &&
        !active ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center gap-3">
              <AppLink
                href="/app/chat"
                className="inline-flex items-center gap-1 text-sm text-[#0A3D45]/60 hover:underline"
                compactPending
              >
                ← Back
              </AppLink>
            </div>
            <h1 className="mt-2 shrink-0 font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {listTitle}
            </h1>
            <ul className="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto">
              {listItems.map((g) => {
                const title =
                  tab === "dms" ? dmDisplayName(g.members, userId) : g.name;
                const last = g.messages[0];
                const unread = unreadCounts.get(g.id) ?? 0;
                return (
                  <li key={g.id}>
                    <div className="group relative flex items-stretch rounded-lg border border-[#0A3D45]/10 bg-[#0A3D45]/[0.02] transition hover:border-[#0A3D45]/20 hover:bg-[#0A3D45]/[0.05]">
                      <AppLink
                        href={threadHref(tab, g.id)}
                        pending="sheen"
                        className="relative flex min-w-0 flex-1 items-center gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-semibold text-[#0A3D45]">
                              {title}
                            </span>
                            {tab === "dms" && g.closedAt ? (
                              <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-[#0A3D45]/45">
                                Closed
                              </span>
                            ) : null}
                            {unread > 0 ? (
                              <span className="rounded-full bg-[#E85D4C] px-1.5 text-[11px] font-semibold leading-5 text-white">
                                {unread > 99 ? "99+" : unread}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate text-sm text-[#0A3D45]/55">
                            {last
                              ? `${last.sender.id === userId ? "You" : personLabel(last.sender)}: ${snippet(last.body)}`
                              : snippet(undefined)}
                          </p>
                        </div>
                      </AppLink>
                      <div className="flex items-center pr-2">
                        <ChatRowMenu
                          groupId={g.id}
                          isDirect={g.isDirect}
                          canDelete={canDeleteGroup(g)}
                          canLeave={!(g.workspaceId && !g.isDirect && !g.isSideChat)}
                          isClosed={Boolean(g.closedAt)}
                          listTab={tab}
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
              {listItems.length === 0 ? (
                <li className="text-sm text-[#0A3D45]/55">{listEmpty}</li>
              ) : null}
            </ul>
          </div>
        ) : null}

        {active ? (
          <>
            <MarkChatSeen groupId={active.id} />
            <div className="flex shrink-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <AppLink
                  href={listHref(listKindForGroup(active))}
                  className="inline-flex items-center gap-1 text-sm text-[#0A3D45]/60 hover:underline"
                  compactPending
                >
                  ← Back
                </AppLink>
                <h1 className="mt-1 font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
                  {active.isDirect
                    ? dmDisplayName(active.members, userId)
                    : active.name}
                </h1>
                <p className="text-xs text-[#0A3D45]/55">
                  {active.isDirect
                    ? active.members.map((m) => personLabel(m.user)).join(", ")
                    : `${active.members.length} member${active.members.length === 1 ? "" : "s"}`}
                  {active.closedAt ? " · closed" : ""}
                </p>
                {active.workspaceId && !active.isDirect && !active.isSideChat ? (
                  <SideChatBar
                    parentGroupId={active.id}
                    sideChats={sideChats}
                    canCreate={adminWorkspaceIds.has(active.workspaceId)}
                    folders={sideChatFolders.map((folder) => ({
                      id: folder.id,
                      name: folder.parentId ? folder.name : folder.name,
                    }))}
                  />
                ) : null}
                {active.isSideChat && active.parentGroupId ? (
                  <AppLink
                    href={`/app/chat?tab=workspace-groups&group=${active.parentGroupId}`}
                    className="mt-1 inline-flex text-xs text-[#0A3D45]/60 hover:underline"
                  >
                    ← Group chat
                  </AppLink>
                ) : null}
              </div>
              <ChatRowMenu
                groupId={active.id}
                isDirect={active.isDirect}
                canDelete={canDeleteGroup(active)}
                canEditMembers={
                  !active.isDirect &&
                  canDeleteGroup(active) &&
                  !(active.workspaceId && !active.isSideChat)
                }
                canLeave={!(active.workspaceId && !active.isDirect && !active.isSideChat)}
                isClosed={Boolean(active.closedAt)}
                listTab={listKindForGroup(active)}
                currentMembers={active.members.map((m) => ({
                  userId: m.user.id,
                  label: personLabel(m.user),
                }))}
                addCandidates={
                  active.isDirect
                    ? []
                    : active.workspaceId
                      ? (membersByWorkspace[active.workspaceId] ?? []).filter(
                          (c) =>
                            !active.members.some((m) => m.user.id === c.id),
                        )
                      : friendOptions.filter(
                          (c) =>
                            !active.members.some((m) => m.user.id === c.id),
                        )
                }
                addSearchPlaceholder={
                  active.workspaceId ? "Search members" : "Search friends"
                }
                addItemNoun={active.workspaceId ? "member" : "friend"}
              />
            </div>
            {sideChatBlocked ? (
              <p className="mt-4 text-sm text-[#0A3D45]/70">
                This side chat follows a folder you can’t open.
              </p>
            ) : active.closedAt ? (
              <div className="mt-4 flex min-h-0 flex-1 flex-col">
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
                  {threadMessages.map((msg) => (
                    <div key={msg.id} className="text-sm">
                      <span className="font-semibold text-[#0A3D45]">
                        {personLabel(msg.sender)}
                      </span>{" "}
                      <span className="text-xs text-[#0A3D45]/45">
                        {format(msg.createdAt, "MMM d · HH:mm")}
                      </span>
                      <ChatMessageBody body={msg.body} taskMap={taskMap} />
                    </div>
                  ))}
                  {threadMessages.length === 0 ? (
                    <p className="text-sm text-[#0A3D45]/55">
                      No messages yet.
                    </p>
                  ) : null}
                </div>
                <div className="mt-3 shrink-0 border-t border-[#0A3D45]/10 pt-3">
                  <p className="rounded-md bg-[#0A3D45]/[0.05] px-3 py-2 text-sm text-[#0A3D45]/70">
                    This chat was closed. You can still read it, but messaging
                    is off. Start a new DM with them to chat again.
                  </p>
                </div>
              </div>
            ) : myMembership ? (
              <ChatThreadView
                groupId={active.id}
                currentUserId={userId}
                initialMessages={threadMessages.map((msg) => ({
                  id: msg.id,
                  body: msg.body,
                  createdAt: msg.createdAt.toISOString(),
                  senderLabel:
                    msg.senderId === userId
                      ? "You"
                      : personLabel(msg.sender),
                  senderId: msg.senderId,
                }))}
                taskMap={taskMap}
                mentionOptions={filteredMentionOptions}
                taskOptions={taskOptions}
                memberUsernames={active.members.map((m) => ({
                  userId: m.user.id,
                  username: m.user.username,
                }))}
                notifyMode={myMembership.notifyMode}
                showTypingLine={active.isDirect}
              />
            ) : null}
          </>
        ) : null}
      </section>

      {showPresencePanel && active ? (
        <ChatPresencePanel
          groupId={active.id}
          mode={active.workspaceId ? "workspace" : "friends"}
          members={presenceMembers}
        />
      ) : null}
    </main>
  );
}
