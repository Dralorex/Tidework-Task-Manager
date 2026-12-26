import { after } from "next/server";
import { redirect } from "next/navigation";
import { AppLink } from "@/app/components/app-link";
import { InlineActionForm } from "@/app/components/forms";
import { FolderActions } from "@/app/components/folder-actions";
import { OnboardingFolderBubbles } from "@/app/components/onboarding-folder-bubbles";
import { SoftNavLink } from "@/app/components/soft-nav";
import { WorkspaceFoldersSidebar } from "@/app/components/workspace-folders-sidebar";
import { WorkspaceAddTaskPanel } from "@/app/components/workspace-add-task-panel";
import { WorkspaceOnboardingProvider } from "@/app/components/workspace-onboarding-context";
import { WorkspaceSetupChecklist } from "@/app/components/workspace-setup-checklist";
import { OnboardingChooser } from "@/app/components/onboarding-chooser";
import { OnboardingScrollToBlink } from "@/app/components/onboarding-scroll-to-blink";
import {
  WorkspaceSoftNavPanel,
  WorkspaceSoftNavShell,
} from "@/app/components/workspace-soft-nav-shell";
import { WorkspaceTaskList } from "@/app/components/workspace-task-list";
import { ApprovalRequiredSettings } from "@/app/components/approval-required-settings";
import { inviteMemberAction } from "@/app/actions/workspaces";
import { FriendInvitePicker } from "@/app/components/friend-invite-picker";
import { PendingInvitesDropdown } from "@/app/components/pending-invites-dropdown";
import { ChatSidebarSection } from "@/app/components/chat-sidebar-section";
import { WorkspaceMembersPanel } from "@/app/components/workspace-members-panel";
import { WorkspaceRolesPanel } from "@/app/components/workspace-roles-panel";
import { UrgencyChipSettings } from "@/app/components/urgency-chip-settings";
import {
  PersonalWorkspaceInterfacePanel,
  WorkspaceInterfaceDefaultsPanel,
} from "@/app/components/workspace-interface-panels";
import { RoleActivityNotices } from "@/app/components/role-activity-notices";
import { MarkRoleActivitySeen } from "@/app/components/mark-role-activity-seen";
import { getCurrentUser } from "@/lib/auth";
import { noteWorkspaceVisit } from "@/lib/workspace-activity";
import { prisma } from "@/lib/db";
import {
  parsePersonalInterfacePrefs,
  parseWorkspaceInterfaceDefaults,
  resolveInterfacePrefs,
} from "@/lib/interface-prefs";
import { computeFolderTaskCounts, collectSubtreeFolderIds } from "@/lib/folder-counts";
import {
  buildFolderVisibility,
  canAccessFolder,
  canFolderPermission,
  getRoleActivityUnread,
  loadUserCustomRoleIds,
  toFolderAccessRow,
  type FolderAccessRow,
} from "@/lib/folder-access";
import { canEditTask, managerFolderPayload } from "@/lib/folder-permissions";
import { cookies } from "next/headers";
import {
  FOLDER_PREVIEW_COOKIE,
  previewTargetIsCurrentMember,
  resolveFolderPreviewTarget,
} from "@/lib/folder-preview";
import { FolderPreviewBar } from "@/app/components/folder-preview-bar";
import { canEditContent, canManagePeople, isOwnerOnlyAction } from "@/lib/permissions";
import { onboardingAudience } from "@/lib/workspace-onboarding";
import { compareTasksByUrgency } from "@/lib/urgency";
import { utcStartOfDay, zonedDayKey } from "@/lib/calendar-date";
import { resolveUserTimeZone } from "@/lib/user-timezone";
import { personLabel } from "@/lib/utils";
import { searchTaskRelevance } from "@/lib/task-search";
import {
  showingFirstNotice,
  taskDiscussionUnread,
  WORKSPACE_DISCUSSION_TAKE,
  WORKSPACE_TASK_TAKE,
} from "@/lib/task-discussion";
import { parseTagNames } from "@/lib/tags";
import { TagFilterField } from "@/app/components/tag-filter-field";
import { WorkspacePulseStrip } from "@/app/components/workspace-pulse-strip";
import {
  EditWorkspaceButton,
  WorkspaceEditPanels,
  WorkspaceEditProvider,
} from "@/app/components/workspace-edit-bar";
import {
  ArchiveFolderControls,
  ArchiveWorkspacePanel,
} from "@/app/components/archive-controls";
import { canViewArchived, isArchived } from "@/lib/archive";
import {
  buildNestedFolderOptions,
  collectDescendantIds,
} from "@/lib/folder-tree";
import { syncDueRecurrences } from "@/lib/recurrence";
import {
  countOrgPendingInvites,
  getWorkspaceEntitlements,
} from "@/lib/entitlements";
import {
  inviteSeatWarning,
  planMaxSeats,
  seatUsageLabel,
} from "@/lib/invite-seats";

export const metadata = {
  title: "Workspace",
  description: "Folders, tasks, and members in this workspace.",
};

const personSelect = {
  id: true,
  username: true,
  nickname: true,
} as const;

const taskInclude = {
  assignee: { select: personSelect },
  createdBy: { select: personSelect },
  folder: { select: { id: true, name: true } },
  lastUnclaimedBy: { select: personSelect },
  lastSentBackBy: { select: personSelect },
  tags: {
    include: {
      tag: { select: { name: true, isPublic: true, creatorId: true } },
    },
  },
  checklistItems: { select: { label: true }, orderBy: { sortOrder: "asc" as const } },
};

const taskDetailInclude = {
  checklistItems: { orderBy: { sortOrder: "asc" as const } },
  activities: {
    orderBy: { createdAt: "desc" as const },
    take: 20,
    select: {
      id: true,
      message: true,
      createdAt: true,
      type: true,
    },
  },
};

export default async function WorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{
    folder?: string;
    q?: string;
    tag?: string;
    setup?: string;
    inbox?: string;
    task?: string;
    previewAs?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { workspaceId } = await params;
  const sp = await searchParams;
  after(() => {
    void noteWorkspaceVisit(user.id, workspaceId);
  });
  const showSetup = sp.setup === "1";
  const inbox =
    sp.inbox === "mine" ? "mine" : sp.inbox === "review" ? "review" : null;

  const [membership, workspace] = await Promise.all([
    prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: user.id } },
    }),
    prisma.workspace.findUnique({ where: { id: workspaceId } }),
  ]);
  if (!membership || !workspace) redirect("/app");

  // Don't block first paint on recurrence spawn — cron/next load picks up rows.
  after(() => {
    void syncDueRecurrences(workspaceId);
  });

  if (!canViewArchived(user.id, membership.role, workspace)) {
    redirect("/app");
  }

  const workspaceArchived = isArchived(workspace);

  const cookieStore = await cookies();
  const previewRequested = resolveFolderPreviewTarget({
    queryPreviewAs: sp.previewAs,
    cookieValue: cookieStore.get(FOLDER_PREVIEW_COOKIE)?.value,
    workspaceId,
    sessionToken:
      cookieStore.get("rowgon_session")?.value ??
      cookieStore.get("tidework_session")?.value,
    viewerCanManagePeople: canManagePeople(membership.role),
  });
  const previewMembership =
    previewRequested && canManagePeople(membership.role)
      ? await prisma.membership.findUnique({
          where: {
            workspaceId_userId: { workspaceId, userId: previewRequested },
          },
          include: {
            user: {
              select: {
                id: true,
                username: true,
                nickname: true,
                deletedAt: true,
                deletedUsername: true,
              },
            },
          },
        })
      : null;
  const previewing = Boolean(
    previewMembership &&
      previewMembership.userId !== user.id &&
      previewTargetIsCurrentMember({
        membershipFound: true,
        deletedAt: previewMembership.user.deletedAt,
      }),
  );
  const folderViewer =
    previewing && previewMembership ? previewMembership : membership;
  const { privateTagWhere, privateTagsOwnerId } = await import(
    "@/lib/folder-preview"
  );
  const privateUserId = privateTagsOwnerId(membership.userId);

  const [folderRecordsAll, userRoleIds, adminRoleIds, workspaceRoles] = await Promise.all([
    prisma.folder.findMany({
      where: { workspaceId },
      orderBy: { name: "asc" },
      include: {
        requiredRoles: {
          select: {
            roleId: true,
            canView: true,
            canClaim: true,
            canReview: true,
            canAdmin: true,
            role: { select: { hideFolders: true } },
          },
        },
      },
    }),
    loadUserCustomRoleIds(folderViewer.id),
    previewing
      ? loadUserCustomRoleIds(membership.id)
      : Promise.resolve(new Set<string>()),
    prisma.workspaceRole.findMany({
      where: { workspaceId },
      orderBy: { name: "asc" },
      include: { _count: { select: { members: true } } },
    }),
  ]);

  const folderRecords = folderRecordsAll.filter((f) =>
    canViewArchived(folderViewer.userId, folderViewer.role, f),
  );

  const folderAccessRows: FolderAccessRow[] = folderRecords.map((f) =>
    toFolderAccessRow(f),
  );
  const foldersById = new Map(folderAccessRows.map((f) => [f.id, f]));
  const visibilityOpts = { membershipRole: folderViewer.role };
  const visibleFolders = buildFolderVisibility(
    folderAccessRows,
    userRoleIds,
    visibilityOpts,
  );
  const accessibleFolderIds = new Set(
    visibleFolders.filter((f) => f.canAccess).map((f) => f.id),
  );

  const seeHiddenFolders = canManagePeople(folderViewer.role);
  const visibleFolderIds = new Set(visibleFolders.map((folder) => folder.id));
  const folders = seeHiddenFolders
    ? folderRecords
    : folderRecords.filter((folder) => visibleFolderIds.has(folder.id));
  const activeFolders = folders.filter((f) => !isArchived(f));
  const roleOptions = canManagePeople(folderViewer.role)
    ? workspaceRoles.map((r) => ({ id: r.id, name: r.name }))
    : [];

  const countableFolderIds = [...accessibleFolderIds];
  const [taskCountRows, doneCountRows, totalCountRows] = await Promise.all([
    prisma.task.groupBy({
      by: ["folderId"],
      where: {
        workspaceId,
        folderId: { in: countableFolderIds },
        status: "OPEN",
        assigneeId: null,
        deletedAt: null,
      },
      _count: { _all: true },
    }),
    prisma.task.groupBy({
      by: ["folderId"],
      where: {
        workspaceId,
        folderId: { in: countableFolderIds },
        status: "DONE",
        deletedAt: null,
      },
      _count: { _all: true },
    }),
    prisma.task.groupBy({
      by: ["folderId"],
      where: {
        workspaceId,
        folderId: { in: countableFolderIds },
        deletedAt: null,
      },
      _count: { _all: true },
    }),
  ]);
  const countableFolders = folders.filter((folder) =>
    accessibleFolderIds.has(folder.id),
  );
  const directCounts = new Map(
    taskCountRows.map((r) => [r.folderId, r._count._all]),
  );
  const folderCounts = computeFolderTaskCounts(countableFolders, directCounts);
  const directTotalCounts = new Map(
    totalCountRows.map((r) => [r.folderId, r._count._all]),
  );
  const folderDoneCounts = computeFolderTaskCounts(
    countableFolders,
    new Map(doneCountRows.map((r) => [r.folderId, r._count._all])),
  );
  const folderTotalCounts = computeFolderTaskCounts(
    countableFolders,
    directTotalCounts,
  );

  const isRoot = !inbox && !sp.folder;
  const currentFolderId = inbox ? null : (sp.folder ?? null);
  const currentFolder = currentFolderId
    ? (folders.find((f) => f.id === currentFolderId) ?? null)
    : null;
  const folderArchived = Boolean(currentFolder && isArchived(currentFolder));

  if (currentFolderId && !currentFolder) {
    redirect(`/app/w/${workspaceId}`);
  }

  if (
    currentFolder &&
    !canAccessFolder(currentFolder.id, foldersById, userRoleIds, visibilityOpts)
  ) {
    redirect(`/app/w/${workspaceId}`);
  }

  const childFolders = inbox
    ? []
    : visibleFolders.filter((f) => {
        if (f.parentId !== (currentFolder?.id ?? null)) return false;
        const record = folders.find((row) => row.id === f.id);
        if (!record) return false;
        if (!currentFolder || !isArchived(currentFolder)) {
          return !isArchived(record);
        }
        return true;
      });

  const parentFolder = currentFolder?.parentId
    ? (folders.find((f) => f.id === currentFolder.parentId) ?? null)
    : null;

  const backHref = inbox
    ? `/app/w/${workspaceId}`
    : currentFolder
      ? parentFolder
        ? `/app/w/${workspaceId}?folder=${parentFolder.id}`
        : `/app/w/${workspaceId}`
      : null;
  const backLabel = inbox
    ? "All Tasks"
    : currentFolder
      ? parentFolder
        ? parentFolder.name
        : "All Tasks"
      : null;

  const q = sp.q?.trim() ?? "";
  const tagFilterRaw = sp.tag?.trim() ?? "";
  const tagFilters = parseTagNames(tagFilterRaw);

  const tagScopeFolderIds = collectSubtreeFolderIds(
    currentFolder?.id ?? null,
    folders,
    accessibleFolderIds,
  );

  // Folder browse stays local; tag filter includes the folder subtree so
  // tags from lower paths remain useful.
  const inboxFolderFilter = canManagePeople(folderViewer.role)
    ? {}
    : { folderId: { in: [...accessibleFolderIds] } };

  const taskFolderIds = inbox
    ? []
    : isRoot
      ? [...accessibleFolderIds]
      : tagFilters.length > 0 && currentFolder
        ? tagScopeFolderIds
        : currentFolder
          ? [currentFolder.id]
          : [];

  const taskOrderBy = [
    { dueDate: "asc" as const },
    { createdAt: "asc" as const },
    { id: "asc" as const },
  ];
  let tasks =
    inbox === "mine"
      ? await prisma.task.findMany({
          where: {
            workspaceId,
            assigneeId: privateUserId,
            status: { in: ["OPEN", "CLAIMED", "IN_REVIEW"] },
            deletedAt: null,
            ...inboxFolderFilter,
          },
          include: taskInclude,
          orderBy: taskOrderBy,
          take: WORKSPACE_TASK_TAKE,
        })
      : inbox === "review"
        ? await prisma.task.findMany({
            where: {
              workspaceId,
              status: "IN_REVIEW",
              deletedAt: null,
              ...inboxFolderFilter,
            },
            include: taskInclude,
            orderBy: taskOrderBy,
            take: WORKSPACE_TASK_TAKE,
          })
        : taskFolderIds.length === 0
          ? []
          : await prisma.task.findMany({
              where: {
                workspaceId,
                folderId: { in: taskFolderIds },
                deletedAt: null,
              },
              include: taskInclude,
              orderBy: taskOrderBy,
              take: WORKSPACE_TASK_TAKE,
            });
  const tasksTruncated = tasks.length === WORKSPACE_TASK_TAKE;

  const [publicTagsInScope, privateTagsForUser] = await Promise.all([
    tagScopeFolderIds.length === 0
      ? Promise.resolve([] as { name: string }[])
      : prisma.tag.findMany({
          where: {
            workspaceId,
            isPublic: true,
            tasks: {
              some: { task: { folderId: { in: tagScopeFolderIds } } },
            },
          },
          orderBy: { name: "asc" },
          select: { name: true },
        }),
    prisma.tag.findMany({
      where: privateTagWhere(workspaceId, membership.userId),
      orderBy: { name: "asc" },
      select: { name: true },
    }),
  ]);

  const publicTagOptions = publicTagsInScope.map((t) => t.name);
  const privateTagOptions = privateTagsForUser.map((t) => t.name);
  const searchTagOptions = Array.from(
    new Set([...publicTagOptions, ...privateTagOptions]),
  ).sort((a, b) => a.localeCompare(b));

  const discussionTaskIds = tasks.map((task) => task.id);
  const [discussionComments, discussionReads] =
    discussionTaskIds.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.taskComment.findMany({
            where: { taskId: { in: discussionTaskIds }, deletedAt: null },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: WORKSPACE_DISCUSSION_TAKE,
            select: {
              taskId: true,
              authorId: true,
              createdAt: true,
              deletedAt: true,
              ...(q ? { body: true } : {}),
            },
          }),
          prisma.taskCommentRead.findMany({
            where: { userId: privateUserId, taskId: { in: discussionTaskIds } },
            select: { taskId: true, lastReadAt: true },
          }),
        ]);
  const readAtByTask = new Map(discussionReads.map((row) => [row.taskId, row.lastReadAt]));
  const discussionTruncated = discussionComments.length === WORKSPACE_DISCUSSION_TAKE;
  const commentsByTask = new Map<string, typeof discussionComments>();
  for (const comment of discussionComments) {
    const list = commentsByTask.get(comment.taskId) ?? [];
    list.push(comment);
    commentsByTask.set(comment.taskId, list);
  }

  const urgencyNow = new Date();
  const urgencyTimeZone = await resolveUserTimeZone(user.timeZone);
  tasks = tasks
    .map((t) => ({
      ...t,
      tags: t.tags.filter(
        (tt) =>
          tt.tag.isPublic ||
          (tt.tag.creatorId === privateUserId && t.assigneeId === privateUserId),
      ),
    }))
    .sort((a, b) =>
      compareTasksByUrgency(a, b, urgencyNow, urgencyTimeZone),
    );

  tasks = tasks.filter((task) => accessibleFolderIds.has(task.folderId));

  if (q || tagFilters.length > 0) {
    tasks = tasks
      .map((t) => ({
        task: t,
        relevance: q
          ? searchTaskRelevance(q, {
              ...t,
              comments: (commentsByTask.get(t.id) ?? []).map((comment) => ({
                body: "body" in comment ? String(comment.body ?? "") : "",
              })),
            })
          : 1,
      }))
      .filter(({ task, relevance }) => {
        if (q && relevance <= 0) return false;
        if (tagFilters.length > 0) {
          const names = new Set(task.tags.map((tt) => tt.tag.name));
          // All selected tags must be present (AND).
          if (!tagFilters.every((tag) => names.has(tag))) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          b.relevance - a.relevance ||
          compareTasksByUrgency(a.task, b.task, urgencyNow, urgencyTimeZone),
      )
      .map(({ task }) => task);
  }

  const focusTaskId = sp.task?.trim() || "";
  let taskMissing = false;
  if (focusTaskId && !tasks.some((task) => task.id === focusTaskId)) {
    const found = await prisma.task.findFirst({
      where: { id: focusTaskId, workspaceId, deletedAt: null },
      select: { folderId: true },
    });
    if (
      found &&
      found.folderId &&
      accessibleFolderIds.has(found.folderId) &&
      sp.folder !== found.folderId &&
      !inbox
    ) {
      redirect(
        `/app/w/${workspaceId}?folder=${found.folderId}&task=${focusTaskId}`,
      );
    }
    taskMissing = true;
  }

  let focusedDetail: {
    checklistItems: { id: string; label: string; done: boolean; sortOrder: number }[];
    activities: { id: string; message: string; createdAt: Date; type: string }[];
  } | null = null;
  if (focusTaskId && !taskMissing) {
    focusedDetail = await prisma.task.findFirst({
      where: { id: focusTaskId, workspaceId, deletedAt: null },
      select: taskDetailInclude,
    });
  }

  const canEditBase = !previewing && canEditContent(membership.role);
  const canEdit =
    canEditBase &&
    !workspaceArchived &&
    !folderArchived &&
    (!currentFolder || accessibleFolderIds.has(currentFolder.id));
  const canCreateTask =
    !previewing &&
    !workspaceArchived &&
    !folderArchived &&
    Boolean(currentFolder) &&
    canFolderPermission(
      currentFolder!.id,
      foldersById,
      userRoleIds,
      "claim",
      visibilityOpts,
    );
  const canInvite =
    !previewing && canManagePeople(membership.role) && !workspaceArchived;
  const canArchive = !previewing && canManagePeople(membership.role);
  const canManageRoles = !previewing && canManagePeople(membership.role);
  const isOwner = !previewing && isOwnerOnlyAction(membership.role);
  const personalInterface = parsePersonalInterfacePrefs(user.interfacePrefsJson);
  const workspaceInterfaceDefaults = parseWorkspaceInterfaceDefaults(
    workspace.interfaceDefaultsJson,
  );
  const ui = resolveInterfacePrefs({
    personal: personalInterface,
    workspaceDefaults: workspaceInterfaceDefaults,
    applyToMembers: workspace.interfaceApplyToMembers,
  });
  const showPulse = ui.pulse;
  const showInboxTabs = ui.inbox;

  const seenRoleIds = previewing ? adminRoleIds : userRoleIds;

  const pulseFolderFilter = canManagePeople(folderViewer.role)
    ? {}
    : { folderId: { in: [...accessibleFolderIds] } };
  const now = new Date();

  const friendLabelSelect = {
    id: true,
    username: true,
    nickname: true,
    deletedAt: true,
    deletedUsername: true,
  } as const;

  const [
    entitlements,
    roleActivity,
    pendingInvites,
    workspaceMembers,
    acceptedFriendships,
    pendingFriendships,
    statusCountRows,
    overdueCount,
    myClaimedCount,
    needsReviewCount,
    taskCount,
    savedTemplates,
  ] = await Promise.all([
    getWorkspaceEntitlements(workspaceId),
    getRoleActivityUnread(privateUserId, workspaceId, seenRoleIds),
    canInvite
      ? prisma.invite.findMany({
          where: {
            workspaceId,
            status: "PENDING",
            expiresAt: { gt: now },
          },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve([]),
    prisma.membership.findMany({
      where: { workspaceId },
      include: {
        user: { select: friendLabelSelect },
        customRoles: { include: { role: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.friendship.findMany({
      where: {
        status: "ACCEPTED",
        OR: [{ requesterId: user.id }, { addresseeId: user.id }],
      },
      include: {
        requester: { select: friendLabelSelect },
        addressee: { select: friendLabelSelect },
      },
    }),
    prisma.friendship.findMany({
      where: {
        status: "PENDING",
        OR: [{ requesterId: user.id }, { addresseeId: user.id }],
      },
      select: { requesterId: true, addresseeId: true },
    }),
    showPulse
      ? prisma.task.groupBy({
          by: ["status"],
          where: { workspaceId, deletedAt: null, ...pulseFolderFilter },
          _count: { _all: true },
        })
      : Promise.resolve([] as { status: string; _count: { _all: number } }[]),
    showPulse
      ? prisma.task.count({
          where: {
            workspaceId,
            deletedAt: null,
            ...pulseFolderFilter,
            dueDate: {
              lt: utcStartOfDay(
                zonedDayKey(now, await resolveUserTimeZone(user.timeZone)),
              ),
            },
            status: { not: "DONE" },
          },
        })
      : Promise.resolve(0),
    prisma.task.count({
      where: {
        workspaceId,
        deletedAt: null,
        ...pulseFolderFilter,
        assigneeId: privateUserId,
        status: { in: ["CLAIMED", "OPEN"] },
      },
    }),
    prisma.task.count({
      where: {
        workspaceId,
        deletedAt: null,
        ...pulseFolderFilter,
        status: "IN_REVIEW",
      },
    }),
    prisma.task.count({
      where: { workspaceId, deletedAt: null, ...pulseFolderFilter },
    }),
    prisma.folderTemplate.findMany({
      where: { workspaceId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, treeJson: true },
    }),
  ]);

  const statusCountMap = new Map(
    statusCountRows.map((r) => [r.status, r._count._all]),
  );
  const counts = showPulse
    ? {
        open: statusCountMap.get("OPEN") ?? 0,
        claimed: statusCountMap.get("CLAIMED") ?? 0,
        inReview: statusCountMap.get("IN_REVIEW") ?? 0,
        overdue: overdueCount,
        done: statusCountMap.get("DONE") ?? 0,
      }
    : null;

  const friendIds = new Set(
    acceptedFriendships.map((row) =>
      row.requesterId === user.id ? row.addresseeId : row.requesterId,
    ),
  );
  const pendingFriendIds = new Set(
    pendingFriendships.flatMap((row) => [row.requesterId, row.addresseeId]),
  );

  const inviteFriends = canInvite
    ? acceptedFriendships.map((row) => {
        const friend =
          row.requesterId === user.id ? row.addressee : row.requester;
        return {
          id: friend.id,
          username: friend.username,
          label: personLabel(friend),
        };
      })
    : [];

  const memberRows = workspaceMembers.map((m) => ({
    userId: m.userId,
    username: m.user.username,
    label: personLabel(m.user),
    role: m.role,
    customRoleIds: managerFolderPayload(
      canManageRoles,
      m.customRoles.map((cr) => cr.roleId),
      [],
    ),
    customRoleNames: managerFolderPayload(
      canManageRoles,
      m.customRoles.map((cr) => cr.role.name),
      [],
    ),
    isSelf: m.userId === user.id,
    isFriend: friendIds.has(m.userId),
    requestPending: pendingFriendIds.has(m.userId),
  }));

  const archiveMembers = workspaceMembers.map((m) => ({
    id: m.user.id,
    username: m.user.username,
  }));

  const assignableMembers = (
    currentFolder
      ? workspaceMembers.filter((m) =>
          canAccessFolder(
            currentFolder.id,
            foldersById,
            new Set(m.customRoles.map((cr) => cr.roleId)),
            { membershipRole: m.role },
          ),
        )
      : workspaceMembers
  ).map((m) => ({
    id: m.user.id,
    username: m.user.username,
  }));
  const hasFolder = activeFolders.length > 0;
  const hasTask = taskCount > 0;
  const hasInvite = pendingInvites.length > 0 || workspaceMembers.length > 1;

  const templateParentFolder =
    currentFolder && !isArchived(currentFolder) ? currentFolder : null;

  const moveableFolders = activeFolders.map((f) => ({
    id: f.id,
    name: f.name,
    parentId: f.parentId,
  }));

  const taskMoveOptions = buildNestedFolderOptions(moveableFolders, {
    includeRoot: false,
  });

  function folderActionsProps(folderId: string, folderName: string) {
    const row = foldersById.get(folderId);
    const exclude = collectDescendantIds(moveableFolders, folderId);
    return {
      workspaceId,
      folderId,
      folderName,
      canManageRoles,
      workspaceRoles: managerFolderPayload(canManageRoles, roleOptions, []),
      requiredRoleIds: managerFolderPayload(
        canManageRoles,
        row?.requiredRoleIds ?? [],
        [],
      ),
      hideFromUnauthorized: managerFolderPayload(
        canManageRoles,
        row?.hideFromUnauthorized ?? false,
        false,
      ),
      alwaysVisible: managerFolderPayload(
        canManageRoles,
        row?.alwaysVisible ?? false,
        false,
      ),
      alwaysAccessible: managerFolderPayload(
        canManageRoles,
        row?.alwaysAccessible ?? false,
        false,
      ),
      currentParentId: row?.parentId ?? null,
      moveOptions: buildNestedFolderOptions(moveableFolders, {
        excludeIds: exclude,
        includeRoot: true,
      }),
    };
  }

  const urgencyChips = {
    showBase: workspace.showUrgencyBase,
    showDate: workspace.showUrgencyDate,
    showTotal: workspace.showUrgencyTotal,
  };

  const pendingInviteCount = await countOrgPendingInvites(workspaceId);
  const seatInput = {
    plan: entitlements.plan,
    memberCount: entitlements.memberCount,
    pendingInviteCount,
    seatQuantity: entitlements.seatQuantity,
    maxSeats: planMaxSeats(entitlements.plan),
  };
  const seatUsage = seatUsageLabel(seatInput);
  const seatWarning = inviteSeatWarning(seatInput);

  const atSeatCap =
    entitlements.definition.maxSeats != null &&
    entitlements.memberCount >= entitlements.definition.maxSeats;

  const editButtons = [
    canEditBase && !workspaceArchived
      ? { id: "folders", label: "Add Folders" }
      : null,
    canInvite && ui.sidebarInvite ? { id: "invite", label: "Invite" } : null,
    canManageRoles && ui.sidebarRoles ? { id: "roles", label: "Roles" } : null,
    canManageRoles ? { id: "urgency", label: "Urgency Chips" } : null,
    isOwner ? { id: "approval", label: "Approval" } : null,
    canManageRoles ? { id: "defaults", label: "Interface Defaults" } : null,
    user.showInterfaceTogglesInWorkspace
      ? { id: "mine", label: "My Interface" }
      : null,
    ui.sidebarMembers ? { id: "members", label: "Members" } : null,
    isOwner
      ? {
          id: "billing",
          label: "Billing",
          href: `/app/w/${workspaceId}/billing`,
        }
      : null,
  ].filter(
    (button): button is { id: string; label: string; href?: string } =>
      button != null,
  );

  const sectionTitle = inbox
    ? inbox === "mine"
      ? "My Claimed"
      : "Needs Review"
    : currentFolder
      ? currentFolder.name
      : "All Tasks";

  const sectionDescription = inbox
    ? inbox === "mine"
      ? "Tasks you’ve claimed across every folder."
      : "Waiting on Editor+ approval across the workspace."
    : folderArchived
      ? "Archived folder — history preserved; new tasks paused."
      : isRoot
        ? "Every task in this workspace, grouped by status. Sort follows the urgency chips that are turned on."
        : "Subfolders and tasks grouped by status. Sort follows the urgency chips that are turned on.";

  const emptyMessage = inbox
    ? inbox === "mine"
      ? "Nothing claimed right now. Open a folder and pick up a task."
      : "No tasks waiting for review."
    : folderArchived
      ? "No tasks in this archived folder."
      : undefined;

  const listIsRoot = Boolean(inbox) || isRoot;

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <WorkspaceSoftNavShell>
      <WorkspaceOnboardingProvider
        workspaceId={workspaceId}
        forceShow={showSetup}
        hasFolder={hasFolder}
        hasTask={hasTask}
        inFolder={Boolean(currentFolder)}
        hasRole={workspaceRoles.length > 0}
        canManageRoles={canManageRoles}
        canEdit={canEditBase && !workspaceArchived}
        audience={onboardingAudience({
          canEdit: canEditBase && !workspaceArchived,
          memberCount: entitlements.memberCount,
        })}
        enabled={ui.onboarding}
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <AppLink
              href="/app"
              className="inline-flex items-center gap-1 text-sm text-[#0A3D45]/60 hover:underline"
              compactPending
            >
              ← Workspaces
            </AppLink>
            <h1 className="mt-1 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
              {workspace.name}
              {workspaceArchived ? (
                <span className="ml-3 align-middle text-sm font-sans font-semibold uppercase tracking-wide text-[#E85D4C]">
                  Archived
                </span>
              ) : null}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="text-sm text-[color:var(--tide-deep)]/60">
                {membership.role === "OWNER"
                  ? "You’re the Owner"
                  : membership.role === "ADMIN"
                    ? "You’re an Admin"
                    : membership.role === "EDITOR"
                      ? "You’re an Editor"
                      : "You’re a Member"}
              </p>
              {canArchive && !workspaceArchived ? (
                <ArchiveWorkspacePanel
                  workspaceId={workspaceId}
                  isArchived={false}
                  members={archiveMembers}
                />
              ) : null}
              {canArchive && !workspaceArchived ? (
                <AppLink
                  href={`/app/w/${workspaceId}/chat-retention`}
                  className="text-sm text-[#0A3D45]/70 underline underline-offset-2"
                >
                  Chat retention
                </AppLink>
              ) : null}
              {isOwner && !workspaceArchived ? (
                <AppLink
                  href={`/app/w/${workspaceId}/enterprise`}
                  className="text-sm text-[#0A3D45]/70 underline underline-offset-2"
                >
                  Enterprise folders
                </AppLink>
              ) : null}
            </div>
          </div>

          {canManagePeople(membership.role) ? (
            <FolderPreviewBar
              workspaceId={workspaceId}
              previewUserId={previewing && previewMembership ? previewMembership.userId : null}
              previewLabel={
                previewing && previewMembership
                  ? personLabel(previewMembership.user)
                  : null
              }
              members={workspaceMembers
                .filter((member) => member.userId !== user.id)
                .map((member) => ({
                  userId: member.userId,
                  label: personLabel(member.user),
                  role: member.role,
                }))}
            />
          ) : null}

          <form className="flex flex-wrap gap-2" action={`/app/w/${workspaceId}`} method="get">
            {currentFolder ? (
              <input type="hidden" name="folder" value={currentFolder.id} />
            ) : null}
            {inbox ? <input type="hidden" name="inbox" value={inbox} /> : null}
            <input
              name="q"
              defaultValue={q}
              placeholder="Search name, notes, checklist, tags, folders, people…"
              className="tide-input min-w-[12rem]"
            />
            <TagFilterField tags={searchTagOptions} defaultValue={tagFilterRaw} />
            <button type="submit" className="tide-btn-secondary text-sm">
              Search
            </button>
          </form>
        </div>

        {workspaceArchived ? (
          <div className="mt-4">
            {canArchive ? (
              <ArchiveWorkspacePanel
                workspaceId={workspaceId}
                isArchived
                members={archiveMembers}
              />
            ) : (
              <div className="rounded-xl border border-[#E85D4C]/25 bg-[#E85D4C]/8 px-3 py-2.5 text-sm text-[#0A3D45]/80">
                This workspace is archived. History stays visible; new work is
                paused.
              </div>
            )}
          </div>
        ) : null}

        {ui.onboarding ? (
          <>
            <OnboardingChooser />
            <OnboardingScrollToBlink />
            <WorkspaceSetupChecklist
              hasFolder={hasFolder}
              hasTask={hasTask}
              hasInvite={hasInvite}
              canInvite={canInvite}
              inFolder={Boolean(currentFolder)}
            />
          </>
        ) : null}

        <WorkspaceEditProvider
          buttons={editButtons}
          capBillingHref={
            atSeatCap && isOwner ? `/app/w/${workspaceId}/billing` : null
          }
          panels={{
            folders: (
              <WorkspaceFoldersSidebar
                workspaceId={workspaceId}
                parentId={currentFolder?.id ?? null}
                parentName={currentFolder?.name ?? null}
                roleNames={roleOptions.map((r) => r.name)}
                canSetAccess={canManageRoles}
                canEdit={canEdit}
                templateParentId={templateParentFolder?.id ?? null}
                templateParentName={templateParentFolder?.name ?? null}
                currentFolderId={currentFolder?.id ?? null}
                canSaveTemplates={canArchive}
                savedTemplates={savedTemplates}
              />
            ),
            invite: (
              <ChatSidebarSection
                title="Invite"
                description="Invite a teammate by username, or type an email. They’ll get a link to join this workspace."
              >
                <p className="text-xs text-[#0A3D45]/70">{seatUsage}</p>
                {seatWarning ? (
                  <p className="rounded-lg bg-[#E85D4C]/12 px-3 py-2 text-xs text-[#9b2f22]">
                    {seatWarning}
                  </p>
                ) : null}
                <InlineActionForm
                  className="flex flex-col gap-2"
                  action={inviteMemberAction}
                  submitLabel="Send invite"
                >
                  <input type="hidden" name="workspaceId" value={workspaceId} />
                  <FriendInvitePicker
                    friends={inviteFriends}
                    targetName="target"
                    excludeIds={workspaceMembers.map((m) => m.userId)}
                  />
                  <select name="role" className="tide-input text-sm" defaultValue="MEMBER">
                    <option value="ADMIN">Admin</option>
                    <option value="EDITOR">Editor</option>
                    <option value="MEMBER">Member</option>
                  </select>
                </InlineActionForm>
                <PendingInvitesDropdown
                  invites={pendingInvites.map((inv) => ({
                    id: inv.id,
                    label: inv.targetUsername ?? inv.targetEmail ?? "invite",
                    role: inv.role,
                    token: inv.token,
                  }))}
                />
              </ChatSidebarSection>
            ),
            roles: canManageRoles ? (
              <WorkspaceRolesPanel
                workspaceId={workspaceId}
                roles={workspaceRoles.map((r) => ({
                  id: r.id,
                  name: r.name,
                  memberCount: r._count.members,
                  hideFolders: r.hideFolders,
                }))}
                canManage={canManageRoles}
                folders={folderRecords
                  .filter((folder) => !isArchived(folder))
                  .map((folder) => ({
                  id: folder.id,
                  name: folder.name,
                  parentId: folder.parentId,
                  restricted:
                    folder.requiredRoles.length > 0 || folder.hideFromUnauthorized,
                  alwaysAccessible: folder.alwaysAccessible,
                  updatedAt: folder.updatedAt.toISOString(),
                }))}
                grants={folderRecords
                  .filter((folder) => !isArchived(folder))
                  .flatMap((folder) =>
                  folder.requiredRoles.map((grant) => ({
                    folderId: folder.id,
                    roleId: grant.roleId,
                    canView: grant.canView,
                    canClaim: grant.canClaim,
                    canReview: grant.canReview,
                    canAdmin: grant.canAdmin,
                  })),
                )}
              />
            ) : null,
            approval: isOwner ? (
              <ApprovalRequiredSettings
                workspaceId={workspaceId}
                members={workspaceMembers.map((member) => ({
                  userId: member.userId,
                  membershipId: member.id,
                  label: personLabel(member.user),
                  role: member.role,
                  mustSendApproval: member.mustSendApproval,
                }))}
              />
            ) : null,
            urgency: (
              <UrgencyChipSettings
                workspaceId={workspaceId}
                showBase={workspace.showUrgencyBase}
                showDate={workspace.showUrgencyDate}
                showTotal={workspace.showUrgencyTotal}
                canManage={canManageRoles}
              />
            ),
            defaults: (
              <WorkspaceInterfaceDefaultsPanel
                workspaceId={workspaceId}
                applyToMembers={workspace.interfaceApplyToMembers}
                defaults={workspaceInterfaceDefaults}
              />
            ),
            mine: <PersonalWorkspaceInterfacePanel prefs={personalInterface} />,
            members: (
              <WorkspaceMembersPanel
                workspaceId={workspaceId}
                members={memberRows}
                viewerRole={membership.role}
                workspaceRoles={roleOptions}
                seatUsage={seatUsage}
                seatWarning={seatWarning}
              />
            ),
          }}
        >
        <WorkspacePulseStrip
          workspaceId={workspaceId}
          counts={counts}
          canReview={canEditBase && !workspaceArchived}
          inbox={inbox}
          myClaimedCount={myClaimedCount}
          needsReviewCount={needsReviewCount}
          showPulse={showPulse}
          showInbox={showInboxTabs}
          trailing={
            editButtons.length > 0 ? <EditWorkspaceButton /> : null
          }
        />
        <WorkspaceEditPanels />

        {roleActivity.length > 0 ? (
          <div className="mt-6">
            <RoleActivityNotices workspaceId={workspaceId} items={roleActivity} />
          </div>
        ) : null}

        {currentFolder ? (
          <MarkRoleActivitySeen
            workspaceId={workspaceId}
            folderId={currentFolder.id}
          />
        ) : null}

        <div className="mt-8">
          <WorkspaceSoftNavPanel>
          <section className="space-y-6">
            <div className="tide-panel p-5">
              {backHref && backLabel ? (
                <SoftNavLink
                  href={backHref}
                  pending="dot"
                  compactPending
                  className="relative inline-flex items-center gap-1 text-sm text-[#0A3D45]/60 hover:underline"
                >
                  ← {backLabel}
                </SoftNavLink>
              ) : null}
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
                  {sectionTitle}
                  {folderArchived ? (
                    <span className="ml-2 align-middle text-sm font-sans font-semibold uppercase tracking-wide text-[#E85D4C]">
                      Archived
                    </span>
                  ) : null}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  {!inbox && currentFolder ? (
                    <SoftNavLink
                      href={`/app/w/${workspaceId}`}
                      pending="dot"
                      compactPending
                      className="tide-btn-secondary relative inline-flex items-center gap-1 !px-3 !py-1.5 text-xs"
                    >
                      See All Tasks
                    </SoftNavLink>
                  ) : null}
                  {!inbox && canEdit && currentFolder ? (
                    <FolderActions
                      {...folderActionsProps(currentFolder.id, currentFolder.name)}
                    />
                  ) : null}
                  {!inbox &&
                  canArchive &&
                  currentFolder &&
                  !workspaceArchived &&
                  !folderArchived ? (
                    <ArchiveFolderControls
                      workspaceId={workspaceId}
                      folderId={currentFolder.id}
                      folderName={currentFolder.name}
                      isArchived={false}
                      members={archiveMembers}
                    />
                  ) : null}
                </div>
              </div>
              <p className="text-sm text-[#0A3D45]/60">{sectionDescription}</p>
              {showingFirstNotice(WORKSPACE_TASK_TAKE, tasksTruncated, "tasks") ? (
                <p className="mt-2 text-xs text-[#0A3D45]/60">
                  {showingFirstNotice(WORKSPACE_TASK_TAKE, tasksTruncated, "tasks")}
                </p>
              ) : null}
              {showingFirstNotice(
                WORKSPACE_DISCUSSION_TAKE,
                discussionTruncated,
                "comments",
              ) ? (
                <p className="mt-1 text-xs text-[#0A3D45]/60">
                  {showingFirstNotice(
                    WORKSPACE_DISCUSSION_TAKE,
                    discussionTruncated,
                    "comments",
                  )}
                  {q ? " Search uses those comments." : ""}
                </p>
              ) : null}

              {!inbox &&
              canArchive &&
              currentFolder &&
              !workspaceArchived &&
              folderArchived ? (
                <ArchiveFolderControls
                  workspaceId={workspaceId}
                  folderId={currentFolder.id}
                  folderName={currentFolder.name}
                  isArchived
                  members={archiveMembers}
                />
              ) : null}

              {!inbox && childFolders.length > 0 ? (
                <OnboardingFolderBubbles
                  workspaceId={workspaceId}
                  showStats={ui.folderStats}
                  childFolders={childFolders.map((f) => ({
                    id: f.id,
                    name: f.name,
                    locked: f.locked,
                    restricted:
                      f.requiredRoleIds.length > 0 || f.hideFromUnauthorized,
                    done: folderDoneCounts.get(f.id) ?? 0,
                    total: folderTotalCounts.get(f.id) ?? 0,
                    unclaimed: folderCounts.get(f.id) ?? 0,
                    showActions: canEdit && f.canAccess,
                    folderActions: folderActionsProps(f.id, f.name),
                  }))}
                />
              ) : null}

              {!inbox && isRoot && canEdit ? (
                <p className="mt-4 text-sm text-[#0A3D45]/65">
                  Open a folder to add tasks. All Tasks lists everything by status.
                </p>
              ) : null}
            </div>

            {!inbox && canCreateTask && currentFolder ? (
              <WorkspaceAddTaskPanel
                workspaceId={workspaceId}
                folderId={currentFolder.id}
                publicTagOptions={publicTagOptions}
                assignableMembers={assignableMembers}
              />
            ) : null}

            {taskMissing ? (
              <p className="mb-3 rounded-lg bg-[#9b2f22]/10 px-3 py-2 text-sm text-[#9b2f22]">
                Task no longer available.
              </p>
            ) : null}
            <WorkspaceTaskList
              workspaceId={workspaceId}
              userId={privateUserId}
              canEdit={canEdit}
              canModerateDiscussion={!previewing && canManagePeople(membership.role)}
              mustSendApproval={membership.mustSendApproval}
              completeRole={membership.role}
              memberCount={entitlements.memberCount}
              isRoot={listIsRoot}
              folderId={listIsRoot ? null : currentFolder?.id}
              tasks={tasks.map((task) => ({
                ...task,
                checklistItems:
                  task.id === focusTaskId
                    ? (focusedDetail?.checklistItems ?? []).map((item) => ({
                        id: item.id,
                        label: item.label,
                        done: item.done,
                      }))
                    : [],
                activities:
                  task.id === focusTaskId ? (focusedDetail?.activities ?? []) : [],
                detailsLoaded: task.id === focusTaskId && Boolean(focusedDetail),
                unreadDiscussion: taskDiscussionUnread({
                  viewerId: privateUserId,
                  lastReadAt: readAtByTask.get(task.id) ?? null,
                  comments: commentsByTask.get(task.id) ?? [],
                }),
                createdById: task.createdBy.id,
                canClaimFolder:
                  !previewing &&
                  canFolderPermission(
                    task.folderId,
                    foldersById,
                    userRoleIds,
                    "claim",
                    visibilityOpts,
                  ),
                canEditTask:
                  !previewing &&
                  canEditTask(task.folderId, foldersById, userRoleIds, {
                    ...visibilityOpts,
                    userId: user.id,
                    createdById: task.createdBy.id,
                  }),
                canAdminFolder:
                  !previewing &&
                  canFolderPermission(
                    task.folderId,
                    foldersById,
                    userRoleIds,
                    "admin",
                    visibilityOpts,
                  ),
                canReviewFolder:
                  !previewing &&
                  canFolderPermission(
                    task.folderId,
                    foldersById,
                    userRoleIds,
                    "review",
                    visibilityOpts,
                  ),
              }))}
              focusTaskId={taskMissing ? undefined : focusTaskId || undefined}
              listVersion={Date.now()}
              publicTagOptions={publicTagOptions}
              privateTagOptions={privateTagOptions}
              urgencyChips={urgencyChips}
              assignableMembers={assignableMembers}
              moveOptions={taskMoveOptions}
              emptyMessage={emptyMessage}
              reviewOnly={inbox === "review"}
              reviewEmptyHref={`/app/w/${workspaceId}`}
              showRecurrenceChip={ui.recurrenceChip}
              showTaskHistory={ui.taskHistory}
            />
          </section>
          </WorkspaceSoftNavPanel>
        </div>
        </WorkspaceEditProvider>
      </WorkspaceOnboardingProvider>
      </WorkspaceSoftNavShell>
    </main>
  );
}
