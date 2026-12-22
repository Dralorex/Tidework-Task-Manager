import { redirect } from "next/navigation";
import {
  CalendarBoard,
  type CalendarBoardEvent,
} from "@/app/components/calendar-board";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { nextPaymentCalendarDate } from "@/lib/calendar-payment";
import {
  calendarTaskHref,
  calendarTaskSourceLabel,
  canMoveCalendarTask,
} from "@/lib/calendar-task-display";
import { loadCalendarTasks } from "@/lib/calendar-tasks";
import { canEditContent } from "@/lib/permissions";
import { PLANS, type PlanId } from "@/lib/plans";
import { resolveUserTimeZone } from "@/lib/user-timezone";
import { personLabel } from "@/lib/utils";

export const metadata = {
  title: "Calendar",
  description: "Due dates, events, and birthdays.",
};

function birthdayDate(birthday: Date) {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), birthday.getUTCMonth(), birthday.getUTCDate(), 12),
  );
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{
    scope?: string;
    workspaceId?: string;
    workspaceIds?: string;
    view?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const timeZone = await resolveUserTimeZone(user.timeZone);

  const sp = await searchParams;
  const requestedScope = sp.scope === "workspace" ? "workspace" : "personal";
  const view =
    sp.view === "week" ||
    sp.view === "day" ||
    sp.view === "agenda" ||
    sp.view === "list"
      ? sp.view === "list"
        ? "agenda"
        : sp.view
      : "month";

  const [memberships, filters] = await Promise.all([
    prisma.membership.findMany({
      where: { userId: user.id },
      include: { workspace: true },
      orderBy: { workspace: { name: "asc" } },
    }),
    prisma.calendarWorkspaceFilter.findMany({
      where: { userId: user.id },
    }),
  ]);

  const membershipIds = new Set(memberships.map((m) => m.workspaceId));
  const fromCsv = String(sp.workspaceIds ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const requestedIds = [...fromCsv, ...(sp.workspaceId ? [sp.workspaceId] : [])].filter(
    (id, index, arr) => membershipIds.has(id) && arr.indexOf(id) === index,
  );
  const selectedWorkspaceIds =
    requestedIds.length > 0
      ? requestedIds
      : memberships[0]
        ? [memberships[0].workspaceId]
        : [];
  const scope =
    requestedScope === "workspace" && selectedWorkspaceIds.length > 0
      ? "workspace"
      : "personal";
  const workspaceId = scope === "workspace" ? selectedWorkspaceIds[0] ?? null : null;
  const filterByWorkspace = new Map(
    filters.map((filter) => [filter.workspaceId, filter.enabled]),
  );
  const enabledWorkspaceIds = memberships
    .filter((membership) => filterByWorkspace.get(membership.workspaceId) !== false)
    .map((membership) => membership.workspaceId);

  const birthdayWorkspaceIds =
    scope === "workspace" && selectedWorkspaceIds.length > 0
      ? selectedWorkspaceIds
      : enabledWorkspaceIds;

  const taskWorkspaceIds =
    scope === "personal"
      ? enabledWorkspaceIds
      : scope === "workspace"
        ? selectedWorkspaceIds
        : [];

  const [
    personalEvents,
    hiddenPersonalEvents,
    workspaceEvents,
    calendarTasks,
    birthdayShares,
    birthdays,
  ] = await Promise.all([
    scope === "personal"
      ? prisma.personalCalendarEvent.findMany({
          where: { userId: user.id, hidden: false },
          orderBy: { date: "asc" },
        })
      : [],
    scope === "personal"
      ? prisma.personalCalendarEvent.findMany({
          where: { userId: user.id, hidden: true },
          orderBy: { date: "asc" },
        })
      : [],
    scope === "workspace" && selectedWorkspaceIds.length > 0
      ? prisma.workspaceCalendarEvent.findMany({
          where: { workspaceId: { in: selectedWorkspaceIds } },
          include: { createdBy: true, workspace: true },
          orderBy: { date: "asc" },
        })
      : [],
    loadCalendarTasks({
      userId: user.id,
      memberships,
      workspaceIds: taskWorkspaceIds,
      scope,
    }),
    scope === "personal" && user.showBirthdaysOnCalendar
      ? prisma.birthdayShare.findMany({
          where: { viewerId: user.id, status: "ACTIVE" },
          include: { owner: true },
        })
      : [],
    (scope === "workspace" || user.showBirthdaysOnCalendar) &&
    birthdayWorkspaceIds.length > 0
      ? prisma.workspaceBirthdayRequest.findMany({
          where: {
            workspaceId: { in: birthdayWorkspaceIds },
            status: "ACTIVE",
          },
          include: { subject: true, workspace: true },
        })
      : [],
  ]);

  function mapPersonalEvent(
    event: (typeof personalEvents)[number],
  ): CalendarBoardEvent {
    return {
      id: `personal:${event.id}`,
      recordId: event.id,
      kind: "personal",
      title: event.title,
      description: event.description,
      date: event.date.toISOString(),
      endDate: event.endDate?.toISOString() ?? null,
      allDay: event.allDay,
      startAt: event.startAt?.toISOString() ?? null,
      endAt: event.endAt?.toISOString() ?? null,
      recurrenceCadence: event.recurrenceCadence,
      recurrenceUntil: event.recurrenceUntil?.toISOString() ?? null,
      sourceLabel: "Personal event",
      canMove: true,
    };
  }

  const events: CalendarBoardEvent[] = [
    ...personalEvents.map(mapPersonalEvent),
    ...workspaceEvents.map((event) => {
      const membership = memberships.find(
        (m) => m.workspaceId === event.workspaceId,
      );
      const canEditWs = membership ? canEditContent(membership.role) : false;
      return {
        id: `workspace:${event.id}`,
        recordId: event.id,
        kind: "workspace" as const,
        title: event.title,
        description: event.description,
        date: event.date.toISOString(),
        endDate: event.endDate?.toISOString() ?? null,
        allDay: event.allDay,
        startAt: event.startAt?.toISOString() ?? null,
        endAt: event.endAt?.toISOString() ?? null,
        recurrenceCadence: event.recurrenceCadence,
        recurrenceUntil: event.recurrenceUntil?.toISOString() ?? null,
        sourceLabel: `${event.workspace?.name ?? "Workspace"} · added by ${personLabel(event.createdBy)}`,
        canMove: canEditWs,
      };
    }),
    ...calendarTasks.map((task) => {
      const membership = memberships.find(
        (m) => m.workspaceId === task.workspaceId,
      );
      return {
        id: `task:${task.id}`,
        recordId: task.id,
        kind: "task" as const,
        title: task.name,
        description: task.description,
        date: task.dueDate.toISOString(),
        allDay: true,
        startAt: null,
        endAt: null,
        sourceLabel: calendarTaskSourceLabel(task),
        href: calendarTaskHref(task),
        canMove: membership
          ? canMoveCalendarTask({
              assigneeId: task.assigneeId,
              userId: user.id,
              role: membership.role,
            })
          : false,
      };
    }),
  ];

  const birthdayEvents = new Map<string, CalendarBoardEvent>();
  for (const share of birthdayShares) {
    if (!share.owner.birthday) continue;
    birthdayEvents.set(share.ownerId, {
      id: `birthday:${share.ownerId}`,
      recordId: share.id,
      kind: "birthday",
      title: `${personLabel(share.owner)}’s birthday`,
      description: "Shared with you",
      date: birthdayDate(share.owner.birthday).toISOString(),
      allDay: true,
      startAt: null,
      endAt: null,
      sourceLabel: "Friend birthday",
    });
  }
  for (const birthday of birthdays) {
    if (!birthday.subject.birthday) continue;
    const existing = birthdayEvents.get(birthday.subjectId);
    birthdayEvents.set(birthday.subjectId, {
      id: existing?.id ?? `birthday:${birthday.subjectId}`,
      recordId: birthday.id,
      kind: "birthday",
      title: `${personLabel(birthday.subject)}’s birthday`,
      description: "Approved workspace birthday",
      date: birthdayDate(birthday.subject.birthday).toISOString(),
      allDay: true,
      startAt: null,
      endAt: null,
      sourceLabel: existing
        ? `${existing.sourceLabel} · ${birthday.workspace.name}`
        : birthday.workspace.name,
    });
  }
  events.push(...birthdayEvents.values());

  const paymentScopeIds =
    scope === "workspace" && selectedWorkspaceIds.length > 0
      ? selectedWorkspaceIds
      : enabledWorkspaceIds;
  const ownedForPayment = memberships.filter(
    (membership) =>
      membership.role === "OWNER" &&
      !membership.workspace.archivedAt &&
      paymentScopeIds.includes(membership.workspaceId),
  );
  const organizationIds = [
    ...new Set(
      ownedForPayment
        .map((membership) => membership.workspace.organizationId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const organizations =
    organizationIds.length > 0
      ? await prisma.organization.findMany({
          where: { id: { in: organizationIds } },
          select: { id: true, masterWorkspaceId: true },
        })
      : [];
  const masterByOrg = new Map(
    organizations.map((organization) => [
      organization.id,
      organization.masterWorkspaceId,
    ]),
  );
  const billingWorkspaceIds = [
    ...new Set(
      ownedForPayment.map((membership) => {
        const masterId = membership.workspace.organizationId
          ? masterByOrg.get(membership.workspace.organizationId)
          : null;
        return masterId ?? membership.workspaceId;
      }),
    ),
  ];
  if (billingWorkspaceIds.length > 0) {
    const billings = await prisma.workspaceBilling.findMany({
      where: { workspaceId: { in: billingWorkspaceIds } },
      include: { workspace: { select: { id: true, name: true } } },
    });
    const ownedWorkspaceIds = new Set(
      memberships
        .filter((membership) => membership.role === "OWNER")
        .map((membership) => membership.workspaceId),
    );
    for (const billing of billings) {
      if (!ownedWorkspaceIds.has(billing.workspaceId)) continue;
      const date = nextPaymentCalendarDate(billing, timeZone);
      if (!date) continue;
      const planName = PLANS[billing.plan as PlanId]?.name ?? billing.plan;
      events.push({
        id: `payment:${billing.workspaceId}`,
        recordId: billing.workspaceId,
        kind: "payment",
        title: `Next payment · ${billing.workspace.name}`,
        description: `${planName} renews on this day.`,
        date: date.toISOString(),
        allDay: true,
        startAt: null,
        endAt: null,
        sourceLabel: "Workspace billing",
        href: `/app/w/${billing.workspaceId}/billing`,
        canMove: false,
      });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date));

  return (
    <CalendarBoard
      key={`${scope}:${selectedWorkspaceIds.join(",") || "personal"}:${view}`}
      events={events}
      hiddenEvents={hiddenPersonalEvents.map(mapPersonalEvent)}
      initialScope={scope}
      initialView={view}
      selectedWorkspaceId={workspaceId}
      selectedWorkspaceIds={selectedWorkspaceIds}
      showBirthdays={user.showBirthdaysOnCalendar}
      timeZone={timeZone}
      workspaces={memberships.map((membership) => ({
        id: membership.workspaceId,
        name: membership.workspace.name,
        role: membership.role,
        canEdit: canEditContent(membership.role),
        filterEnabled: filterByWorkspace.get(membership.workspaceId) !== false,
      }))}
    />
  );
}
