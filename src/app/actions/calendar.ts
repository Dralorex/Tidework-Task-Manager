"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import { canAccessFolder, canEditTask } from "@/lib/folder-permissions";
import {
  claimedPeerMoveDenied,
  lockedTaskMutationDenied,
} from "@/lib/locked-task-mutation";
import { canEditContent, requireMembership } from "@/lib/permissions";
import type { ActionResult } from "@/app/actions/auth";
import {
  dateOnlyKey,
  diffCalendarDays,
  parseDateOnly,
  zonedDayKey,
} from "@/lib/calendar-date";
import {
  EVENT_DESCRIPTION_MAX,
  EVENT_TITLE_MAX,
  parseEventTimes,
  parseRecurrenceCadence,
  shiftSpanByDays,
} from "@/lib/calendar-span";
import { resolveUserTimeZone } from "@/lib/user-timezone";

function parseEventFields(formData: FormData, timeZone: string) {
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const dateRaw = String(formData.get("date") ?? "").trim();
  const endDateRaw = String(formData.get("endDate") ?? "").trim();
  const allDay = String(formData.get("allDay") ?? "") === "true";
  const startTime = String(formData.get("startTime") ?? "").trim();
  const endTime = String(formData.get("endTime") ?? "").trim();
  const recurrenceCadence = parseRecurrenceCadence(
    String(formData.get("recurrenceCadence") ?? "").trim(),
  );
  const untilRaw = String(formData.get("recurrenceUntil") ?? "").trim();

  if (!title) return { ok: false as const, error: "Title is required." };
  if (title.length > EVENT_TITLE_MAX) {
    return {
      ok: false as const,
      error: `Title can be at most ${EVENT_TITLE_MAX} characters.`,
    };
  }
  if (description.length > EVENT_DESCRIPTION_MAX) {
    return {
      ok: false as const,
      error: `Description can be at most ${EVENT_DESCRIPTION_MAX} characters.`,
    };
  }
  if (!dateRaw) return { ok: false as const, error: "Pick a date." };

  const times = parseEventTimes({
    dateRaw,
    endDateRaw,
    allDay,
    startTime,
    endTime,
    timeZone,
  });
  if (!times.ok) return times;

  let recurrenceUntil: Date | null = null;
  if (recurrenceCadence && untilRaw) {
    recurrenceUntil = parseDateOnly(untilRaw);
    if (!recurrenceUntil) {
      return { ok: false as const, error: "Invalid repeat-until date." };
    }
    if (untilRaw < dateRaw) {
      return {
        ok: false as const,
        error: "Repeat until must be on or after the start date.",
      };
    }
  }

  return {
    ok: true as const,
    title,
    description,
    date: times.date,
    endDate: times.endDate,
    allDay,
    startAt: times.startAt,
    endAt: times.endAt,
    recurrenceCadence,
    recurrenceUntil,
  };
}

function eventWriteData(parsed: {
  title: string;
  description: string;
  date: Date;
  endDate: Date | null;
  allDay: boolean;
  startAt: Date | null;
  endAt: Date | null;
  recurrenceCadence: string | null;
  recurrenceUntil: Date | null;
}) {
  return {
    title: parsed.title,
    description: parsed.description,
    date: parsed.date,
    endDate: parsed.endDate,
    allDay: parsed.allDay,
    startAt: parsed.startAt,
    endAt: parsed.endAt,
    recurrenceCadence: parsed.recurrenceCadence,
    recurrenceUntil: parsed.recurrenceUntil,
  };
}

export async function createPersonalEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const parsed = parseEventFields(
    formData,
    await resolveUserTimeZone(user.timeZone),
  );
  if (!parsed.ok) return { ok: false, error: parsed.error };

  await prisma.personalCalendarEvent.create({
    data: {
      userId: user.id,
      ...eventWriteData(parsed),
    },
  });

  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function updatePersonalEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const eventId = String(formData.get("eventId") ?? "");
  const parsed = parseEventFields(
    formData,
    await resolveUserTimeZone(user.timeZone),
  );
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const event = await prisma.personalCalendarEvent.findFirst({
    where: { id: eventId, userId: user.id },
  });
  if (!event) return { ok: false, error: "Event not found." };

  const updated = await prisma.personalCalendarEvent.updateMany({
    where: { id: eventId, userId: user.id, updatedAt: event.updatedAt },
    data: {
      ...eventWriteData(parsed),
    },
  });
  if (updated.count !== 1) {
    return { ok: false, error: "This event changed. Reload and try again." };
  }

  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function hidePersonalEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const eventId = String(formData.get("eventId") ?? "");
  const hidden = String(formData.get("hidden") ?? "true") === "true";
  const event = await prisma.personalCalendarEvent.findFirst({
    where: { id: eventId, userId: user.id },
  });
  if (!event) return { ok: false, error: "Event not found." };

  const hiddenWrite = await prisma.personalCalendarEvent.updateMany({
    where: { id: eventId, userId: user.id, updatedAt: event.updatedAt },
    data: { hidden },
  });
  if (hiddenWrite.count !== 1) {
    return { ok: false, error: "This event changed. Reload and try again." };
  }
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function deletePersonalEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const eventId = String(formData.get("eventId") ?? "");
  const event = await prisma.personalCalendarEvent.findFirst({
    where: { id: eventId, userId: user.id },
  });
  if (!event) return { ok: false, error: "Event not found." };

  const removed = await prisma.personalCalendarEvent.deleteMany({
    where: { id: eventId, userId: user.id, updatedAt: event.updatedAt },
  });
  if (removed.count !== 1) return { ok: false, error: "Event not found." };
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function createWorkspaceEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const membership = await requireMembership(workspaceId, user.id);
  if (!canEditContent(membership.role)) {
    return { ok: false, error: "Only editors and above can add workspace events." };
  }

  const parsed = parseEventFields(
    formData,
    await resolveUserTimeZone(user.timeZone),
  );
  if (!parsed.ok) return { ok: false, error: parsed.error };

  await prisma.workspaceCalendarEvent.create({
    data: {
      workspaceId,
      createdById: user.id,
      ...eventWriteData(parsed),
    },
  });

  revalidatePath("/app/calendar");
  revalidatePath(`/app/w/${workspaceId}`);
  return { ok: true };
}

export async function updateWorkspaceEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const eventId = String(formData.get("eventId") ?? "");
  const event = await prisma.workspaceCalendarEvent.findUnique({
    where: { id: eventId },
  });
  if (!event) return { ok: false, error: "Event not found." };

  const membership = await requireMembership(event.workspaceId, user.id);
  if (!canEditContent(membership.role)) {
    return { ok: false, error: "Only editors and above can edit workspace events." };
  }

  const parsed = parseEventFields(
    formData,
    await resolveUserTimeZone(user.timeZone),
  );
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const updated = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM "Membership" WHERE id = ${membership.id} FOR UPDATE`;
    const actor = await tx.membership.findUnique({
      where: { id: membership.id },
      select: { role: true, userId: true, updatedAt: true },
    });
    if (
      !actor ||
      actor.userId !== user.id ||
      actor.updatedAt.getTime() !== membership.updatedAt.getTime() ||
      !canEditContent(actor.role)
    ) {
      return 0;
    }
    return (
      await tx.workspaceCalendarEvent.updateMany({
        where: {
          id: eventId,
          workspaceId: event.workspaceId,
          updatedAt: event.updatedAt,
        },
        data: {
          ...eventWriteData(parsed),
        },
      })
    ).count;
  });
  if (updated !== 1) {
    return { ok: false, error: "This event changed. Reload and try again." };
  }

  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function deleteWorkspaceEventAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const eventId = String(formData.get("eventId") ?? "");
  const event = await prisma.workspaceCalendarEvent.findUnique({
    where: { id: eventId },
  });
  if (!event) return { ok: false, error: "Event not found." };

  const membership = await requireMembership(event.workspaceId, user.id);
  if (!canEditContent(membership.role)) {
    return { ok: false, error: "Only editors and above can delete workspace events." };
  }

  const removed = await prisma.workspaceCalendarEvent.deleteMany({
    where: {
      id: eventId,
      workspaceId: event.workspaceId,
      updatedAt: event.updatedAt,
    },
  });
  if (removed.count !== 1) return { ok: false, error: "Event not found." };
  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function setCalendarWorkspaceFilterAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const enabled = String(formData.get("enabled") ?? "") === "true";

  await requireMembership(workspaceId, user.id);

  await prisma.calendarWorkspaceFilter.upsert({
    where: {
      userId_workspaceId: { userId: user.id, workspaceId },
    },
    create: { userId: user.id, workspaceId, enabled },
    update: { enabled },
  });

  revalidatePath("/app/calendar");
  return { ok: true };
}

export async function setShowBirthdaysAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const show = String(formData.get("show") ?? "") === "true";

  await prisma.user.update({
    where: { id: user.id },
    data: { showBirthdaysOnCalendar: show },
  });

  revalidatePath("/app/calendar");
  revalidatePath("/app/social");
  revalidatePath("/app/profile");
  return { ok: true };
}

export async function toggleFriendBirthdayVisibilityAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const shareId = String(formData.get("shareId") ?? "");
  const show = String(formData.get("show") ?? "") === "true";

  const share = await prisma.birthdayShare.findFirst({
    where: { id: shareId, viewerId: user.id },
  });
  if (!share || (share.status !== "ACTIVE" && share.status !== "HIDDEN")) {
    return { ok: false, error: "Birthday share not found." };
  }

  await prisma.birthdayShare.update({
    where: { id: shareId },
    data: { status: show ? "ACTIVE" : "HIDDEN" },
  });

  revalidatePath("/app/calendar");
  revalidatePath("/app/social");
  return { ok: true };
}
export async function moveCalendarItemAction(
  kind: "personal" | "task" | "workspace",
  recordId: string,
  dateRaw: string,
): Promise<ActionResult> {
  const user = await requireUser();
  const date = parseDateOnly(dateRaw);
  if (!date) {
    return { ok: false, error: "Invalid date." };
  }
  const targetDate = date;
  const timeZone = await resolveUserTimeZone(user.timeZone);

  function movedSpan(event: {
    date: Date;
    endDate: Date | null;
    allDay: boolean;
    startAt: Date | null;
    endAt: Date | null;
  }) {
    const fromDay =
      !event.allDay && event.startAt
        ? zonedDayKey(event.startAt, timeZone)
        : dateOnlyKey(event.date);
    const shifted = shiftSpanByDays(
      event,
      diffCalendarDays(dateRaw, fromDay),
      timeZone,
    );
    const nextDate: Date =
      shifted.date instanceof Date
        ? shifted.date
        : (parseDateOnly(dateOnlyKey(shifted.date)) ?? targetDate);
    return {
      date: nextDate,
      endDate:
        shifted.endDate instanceof Date || shifted.endDate == null
          ? shifted.endDate
          : parseDateOnly(String(shifted.endDate)),
      startAt:
        shifted.startAt instanceof Date || shifted.startAt == null
          ? shifted.startAt
          : new Date(shifted.startAt),
      endAt:
        shifted.endAt instanceof Date || shifted.endAt == null
          ? shifted.endAt
          : new Date(shifted.endAt),
    };
  }

  if (kind === "personal") {
    const event = await prisma.personalCalendarEvent.findFirst({
      where: { id: recordId, userId: user.id },
    });
    if (!event) return { ok: false, error: "Event not found." };
    const moved = await prisma.personalCalendarEvent.updateMany({
      where: { id: recordId, userId: user.id, updatedAt: event.updatedAt },
      data: movedSpan(event),
    });
    if (moved.count !== 1) {
      return { ok: false, error: "This event changed. Reload and try again." };
    }
    revalidatePath("/app/calendar");
    return { ok: true };
  }

  if (kind === "workspace") {
    const event = await prisma.workspaceCalendarEvent.findUnique({
      where: { id: recordId },
    });
    if (!event) return { ok: false, error: "Event not found." };
    const membership = await requireMembership(event.workspaceId, user.id);
    if (!canEditContent(membership.role)) {
      return { ok: false, error: "Only editors and above can move workspace events." };
    }
    const moved = await prisma.workspaceCalendarEvent.updateMany({
      where: {
        id: recordId,
        workspaceId: event.workspaceId,
        updatedAt: event.updatedAt,
      },
      data: movedSpan(event),
    });
    if (moved.count !== 1) {
      return { ok: false, error: "This event changed. Reload and try again." };
    }
    revalidatePath("/app/calendar");
    return { ok: true };
  }

  // task — recordId is the task id
  const task = await prisma.task.findFirst({
    where: { id: recordId, deletedAt: null },
    include: { folder: { select: { updatedAt: true } } },
  });
  if (!task) return { ok: false, error: "Task not found." };
  const folderStamp = task.folder;
  if (!folderStamp) return { ok: false, error: "Task not found." };

  const membership = await prisma.membership.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId: task.workspaceId,
        userId: user.id,
      },
    },
  });
  if (!membership) return { ok: false, error: "Task not found." };
  const membershipStamp = membership.updatedAt;

  const access = await loadMembershipFolderAccess({
    workspaceId: task.workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
  });
  if (
    !access.byId.has(task.folderId) ||
    !canAccessFolder(task.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    })
  ) {
    return { ok: false, error: "Task not found." };
  }
  const lockedStatus = task.status === "IN_REVIEW" || task.status === "DONE";
  if (
    !lockedStatus &&
    !canEditTask(task.folderId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
      userId: user.id,
      createdById: task.createdById,
    })
  ) {
    return { ok: false, error: "You can’t edit this task." };
  }
  const locked = await lockedTaskMutationDenied({
    workspaceId: task.workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    status: task.status,
  });
  if (locked) return { ok: false, error: locked };
  const claimedMove = await claimedPeerMoveDenied({
    workspaceId: task.workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    folderId: task.folderId,
    userId: user.id,
    createdById: task.createdById,
    assigneeId: task.assigneeId,
    status: task.status,
  });
  if (claimedMove) return { ok: false, error: claimedMove };
  const freshMembership = await prisma.membership.findUnique({
    where: { id: membership.id },
    select: { role: true, updatedAt: true },
  });
  if (
    !freshMembership ||
    freshMembership.role !== membership.role ||
    freshMembership.updatedAt.getTime() !== membershipStamp.getTime()
  ) {
    return { ok: false, error: "This task changed. Reload and try again." };
  }

  const moved = await prisma.task.updateMany({
    where: {
      id: task.id,
      status: task.status,
      assigneeId: task.assigneeId,
      folderId: task.folderId,
      deletedAt: null,
      folder: { updatedAt: folderStamp.updatedAt },
      workspace: {
        memberships: {
          some: {
            id: membership.id,
            role: membership.role,
            updatedAt: membershipStamp,
          },
        },
      },
    },
    data: { dueDate: date },
  });
  if (moved.count !== 1) {
    return { ok: false, error: "This task changed. Reload and try again." };
  }
  revalidatePath("/app/calendar");
  revalidatePath(`/app/w/${task.workspaceId}`);
  return { ok: true };
}

