"use client";

import Link from "next/link";
import { PageInfoTip } from "@/app/components/page-info-tip";
import {
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
  subWeeks,
} from "date-fns";
import {
  addCalendarDays,
  dateOnlyKey,
  formatClock,
  formatDateOnly,
  zonedDayKey,
} from "@/lib/calendar-date";
import {
  eventSpanDayKeys,
  expandEventOccurrences,
  parseRecurrenceCadence,
  commitCalendarSeriesDrag,
  seriesStartAfterOccurrenceDrag,
  shiftSpanByDays,
} from "@/lib/calendar-span";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ActionResult } from "@/app/actions/auth";
import { isNextRedirectError } from "@/lib/next-redirect";
import {
  createPersonalEventAction,
  createWorkspaceEventAction,
  deletePersonalEventAction,
  deleteWorkspaceEventAction,
  hidePersonalEventAction,
  setCalendarWorkspaceFilterAction,
  moveCalendarItemAction,
  setShowBirthdaysAction,
  updatePersonalEventAction,
  updateWorkspaceEventAction,
} from "@/app/actions/calendar";

type Scope = "personal" | "workspace";
type View = "month" | "week" | "day" | "agenda";
const CALENDAR_VIEWS: View[] = ["month", "week", "day", "agenda"];

function parseCalendarView(raw: string | null | undefined, fallback: View): View {
  if (raw === "list") return "agenda";
  if (raw === "month" || raw === "week" || raw === "day" || raw === "agenda") {
    return raw;
  }
  return fallback;
}
export type CalendarKind =
  | "personal"
  | "task"
  | "workspace"
  | "birthday"
  | "payment";
type EventAction = (
  previous: ActionResult | null,
  formData: FormData,
) => Promise<ActionResult>;

export type CalendarBoardEvent = {
  id: string;
  recordId: string;
  kind: CalendarKind;
  title: string;
  description: string;
  date: string;
  endDate?: string | null;
  allDay: boolean;
  startAt: string | null;
  endAt: string | null;
  recurrenceCadence?: string | null;
  recurrenceUntil?: string | null;
  seriesId?: string;
  sourceLabel: string;
  href?: string;
  canMove?: boolean;
};

const CalendarTimeZone = createContext("UTC");

function useCalendarTimeZone() {
  return useContext(CalendarTimeZone);
}

const KIND_META: Record<
  CalendarKind,
  { label: string; chip: string; bar: string }
> = {
  personal: {
    label: "Personal",
    chip: "bg-[#3DBEAB]/20 text-[#0A3D45]",
    bar: "bg-[#3DBEAB]",
  },
  task: {
    label: "Task due dates",
    chip: "bg-[#E85D4C]/18 text-[#9b2f22]",
    bar: "bg-[#E85D4C]",
  },
  workspace: {
    label: "Workspace",
    chip: "bg-[#0A3D45]/12 text-[#0A3D45]",
    bar: "bg-[#0A3D45]",
  },
  birthday: {
    label: "Birthday",
    chip: "bg-[#e0b56a]/35 text-[#6b4a12]",
    bar: "bg-[#e0b56a]",
  },
  payment: {
    label: "Payment",
    chip: "bg-[#1F7A8C]/18 text-[#0A3D45]",
    bar: "bg-[#1F7A8C]",
  },
};

const ALL_KINDS: CalendarKind[] = [
  "personal",
  "task",
  "workspace",
  "birthday",
  "payment",
];

function toggleKind(current: CalendarKind[], kind: CalendarKind) {
  if (current.includes(kind)) {
    const next = current.filter((k) => k !== kind);
    // Keep at least one kind visible so the calendar never goes blank by accident.
    return next.length > 0 ? next : current;
  }
  return [...current, kind];
}

function parseActiveKinds(raw: string | null): CalendarKind[] {
  if (!raw) return [...ALL_KINDS];
  const parsed = raw
    .split(",")
    .filter((k): k is CalendarKind =>
      (ALL_KINDS as string[]).includes(k),
    );
  return parsed.length > 0 ? parsed : [...ALL_KINDS];
}

type CalendarWorkspace = {
  id: string;
  name: string;
  role: string;
  canEdit: boolean;
  filterEnabled: boolean;
};

function eventEndDateKey(event: CalendarBoardEvent, timeZone: string) {
  if (event.endDate) return dateOnlyKey(event.endDate);
  if (!event.allDay && event.endAt) return zonedDayKey(event.endAt, timeZone);
  return eventDateKey(event, timeZone);
}

function EventForm({
  action,
  event,
  seriesEvent,
  workspaceId,
  defaultDate,
  onSaved,
}: {
  action: EventAction;
  event?: CalendarBoardEvent;
  seriesEvent?: CalendarBoardEvent;
  workspaceId?: string | null;
  defaultDate?: string;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const timeZone = useCalendarTimeZone();
  const origin = seriesEvent ?? event;
  const initialDate = origin ? eventDateKey(origin, timeZone) : (defaultDate ?? "");
  const initialEnd = origin ? eventEndDateKey(origin, timeZone) : initialDate;
  const editsWholeSeries = Boolean(
    origin && parseRecurrenceCadence(origin.recurrenceCadence),
  );
  const [title, setTitle] = useState(event?.title ?? "");
  const [description, setDescription] = useState(event?.description ?? "");
  const [date, setDate] = useState(initialDate);
  const [endDate, setEndDate] = useState(initialEnd === initialDate ? "" : initialEnd);
  const [allDay, setAllDay] = useState(event?.allDay ?? true);
  const [startTime, setStartTime] = useState(
    event?.startAt ? formatClock(event.startAt, timeZone) : "",
  );
  const [endTime, setEndTime] = useState(
    event?.endAt ? formatClock(event.endAt, timeZone) : "",
  );
  const [recurrenceCadence, setRecurrenceCadence] = useState(
    parseRecurrenceCadence(event?.recurrenceCadence) ?? "",
  );
  const [recurrenceUntil, setRecurrenceUntil] = useState(
    event?.recurrenceUntil ? dateOnlyKey(event.recurrenceUntil) : "",
  );
  const [pending, setPending] = useState(false);
  const submitLock = useRef(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [state, setState] = useState<ActionResult | null>(null);
  const overnight =
    !allDay &&
    Boolean(startTime && endTime && endTime <= startTime) &&
    (!endDate || endDate === date);

  async function onSubmit(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (submitLock.current || pending) return;
    submitLock.current = true;
    const formData = new FormData(formEvent.currentTarget);
    if (editsWholeSeries) {
      if (
        !window.confirm(
          "This edits the whole series. Save changes to every occurrence?",
        )
      ) {
        submitLock.current = false;
        return;
      }
    }
    setPending(true);
    setSavedNote(null);
    try {
      const result = await action(null, formData);
      setState(result);
      if (!result || !result.ok) return;
      if (!event) {
        setTitle("");
        setDescription("");
        setDate(defaultDate ?? "");
        setEndDate("");
        setAllDay(true);
        setStartTime("");
        setEndTime("");
        setRecurrenceCadence("");
        setRecurrenceUntil("");
      }
      try {
        onSaved?.();
        router.refresh();
      } catch (refreshError) {
        if (isNextRedirectError(refreshError)) throw refreshError;
        setSavedNote("Saved. Reload if the page does not update.");
      }
    } catch (error) {
      if (isNextRedirectError(error)) throw error;
      setState({ ok: false, error: "Something went wrong. Try again." });
    } finally {
      submitLock.current = false;
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {event ? <input type="hidden" name="eventId" value={event.recordId} /> : null}
      {editsWholeSeries ? (
        <p className="text-sm text-[#0A3D45]/75 sm:col-span-2">
          This edits the whole series. Dates start from the series origin.
        </p>
      ) : null}
      {workspaceId ? (
        <input type="hidden" name="workspaceId" value={workspaceId} />
      ) : null}
      <label className="text-sm font-medium text-[#0A3D45] sm:col-span-2">
        Title
        <input
          name="title"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="tide-input mt-1 min-w-0 max-w-full"
          placeholder="Event title"
        />
      </label>
      <label className="text-sm font-medium text-[#0A3D45] sm:col-span-2">
        Description
        <textarea
          name="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="tide-input mt-1 min-h-24 min-w-0 max-w-full"
          placeholder="Notes or details"
        />
      </label>
      <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
        Starts on
        <input
          name="date"
          type="date"
          required
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="tide-input mt-1 min-w-0 max-w-full"
        />
      </label>
      <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
        Ends on
        <input
          name="endDate"
          type="date"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          className="tide-input mt-1 min-w-0 max-w-full"
        />
      </label>
      <label className="flex items-center gap-2 self-end pb-3 text-sm text-[#0A3D45] sm:col-span-2">
        <input
          name="allDay"
          type="checkbox"
          value="true"
          checked={allDay}
          onChange={(e) => setAllDay(e.target.checked)}
        />
        All-day event
      </label>
      {!allDay ? (
        <>
          <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
            Starts
            <input
              name="startTime"
              type="time"
              required
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="tide-input mt-1 min-w-0 max-w-full"
            />
          </label>
          <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
            Ends
            <input
              name="endTime"
              type="time"
              required
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="tide-input mt-1 min-w-0 max-w-full"
            />
          </label>
        </>
      ) : null}
      {overnight ? (
        <p className="text-xs text-[#0A3D45]/65 sm:col-span-2">
          This event ends the next day.
        </p>
      ) : null}
      <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
        Repeats
        <select
          name="recurrenceCadence"
          value={recurrenceCadence}
          onChange={(e) => setRecurrenceCadence(e.target.value)}
          className="tide-input mt-1 min-w-0 max-w-full"
        >
          <option value="">Does not repeat</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
        </select>
      </label>
      {recurrenceCadence ? (
        <label className="min-w-0 text-sm font-medium text-[#0A3D45]">
          Repeat until
          <input
            name="recurrenceUntil"
            type="date"
            value={recurrenceUntil}
            onChange={(e) => setRecurrenceUntil(e.target.value)}
            className="tide-input mt-1 min-w-0 max-w-full"
          />
        </label>
      ) : (
        <input type="hidden" name="recurrenceUntil" value="" />
      )}
      {state && !state.ok ? (
        <p className="text-sm text-[#9b2f22] sm:col-span-2">{state.error}</p>
      ) : null}
      {savedNote ? (
        <p className="text-sm text-[#0A3D45]/75 sm:col-span-2">{savedNote}</p>
      ) : null}
      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={pending}
          className="tide-btn-secondary text-sm disabled:opacity-60"
        >
          {pending ? "Working…" : event ? "Save changes" : "Add event"}
        </button>
      </div>
    </form>
  );
}

function QuickActionForm({
  action,
  eventId,
  label,
  hidden,
  danger,
}: {
  action: EventAction;
  eventId: string;
  label: string;
  hidden?: boolean;
  danger?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<ActionResult | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitLock = useRef(false);
  // Saved, but the page has not caught up: a second press only refreshes.
  const saved = useRef(false);

  function onSubmit(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (submitLock.current) return;
    submitLock.current = true;
    const formData = new FormData(formEvent.currentTarget);
    startTransition(async () => {
      try {
        if (!saved.current) {
          let result: ActionResult;
          try {
            result = await action(null, formData);
          } catch (error) {
            if (isNextRedirectError(error)) throw error;
            setState({ ok: false, error: "Something went wrong. Try again." });
            return;
          }
          setState(result);
          if (!result.ok) return;
          saved.current = true;
        }
        try {
          router.refresh();
          saved.current = false;
          setSavedNote(null);
        } catch (refreshError) {
          if (isNextRedirectError(refreshError)) throw refreshError;
          setSavedNote("Saved. Reload if the page does not update.");
        }
      } finally {
        submitLock.current = false;
      }
    });
  }

  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="eventId" value={eventId} />
      {hidden !== undefined ? (
        <input type="hidden" name="hidden" value={String(hidden)} />
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className={
          danger
            ? "text-sm font-semibold text-[#9b2f22]"
            : "text-sm font-semibold text-[#0A3D45]/70"
        }
      >
        {label}
      </button>
      {state && !state.ok ? (
        <p className="mt-1 text-xs text-[#9b2f22]">{state.error}</p>
      ) : null}
      {savedNote ? (
        <p className="mt-1 text-xs text-[#0A3D45]/75">{savedNote}</p>
      ) : null}
    </form>
  );
}

function HiddenEventsPanel({ events }: { events: CalendarBoardEvent[] }) {
  const timeZone = useCalendarTimeZone();
  return (
    <details className="relative">
      <summary className="tide-btn-secondary cursor-pointer list-none text-sm">
        Hidden events{events.length > 0 ? ` (${events.length})` : ""}
      </summary>
      <div className="tide-panel absolute right-0 z-20 mt-2 w-80 space-y-3 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/60">
          Unhide personal events
        </p>
        {events.length > 0 ? (
          <ul className="max-h-72 space-y-3 overflow-y-auto">
            {events.map((event) => (
              <li
                key={event.id}
                className="flex items-start justify-between gap-3 border-b border-[#0A3D45]/10 pb-3 last:border-b-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#0A3D45]">
                    {event.title}
                  </p>
                  <p className="mt-0.5 text-xs text-[#0A3D45]/55">
                    {eventWhen(event, timeZone)}
                  </p>
                </div>
                <QuickActionForm
                  action={hidePersonalEventAction}
                  eventId={event.recordId}
                  label="Unhide"
                  hidden={false}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[#0A3D45]/55">No hidden events.</p>
        )}
      </div>
    </details>
  );
}

function PersonalFilters({
  workspaces,
  showBirthdays,
}: {
  workspaces: CalendarWorkspace[];
  showBirthdays: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [workspaceValues, setWorkspaceValues] = useState(
    Object.fromEntries(
      workspaces.map((workspace) => [workspace.id, workspace.filterEnabled]),
    ),
  );
  const [birthdayValue, setBirthdayValue] = useState(showBirthdays);
  const [error, setError] = useState<string | null>(null);

  const [savedNote, setSavedNote] = useState<string | null>(null);

  function saveFilter(action: EventAction, formData: FormData) {
    setError(null);
    setSavedNote(null);
    startTransition(async () => {
      let result: ActionResult;
      try {
        result = await action(null, formData);
      } catch (error) {
        if (isNextRedirectError(error)) throw error;
        setError("Could not save that filter. Try again.");
        return;
      }
      if (!result || !result.ok) {
        setError(result?.error ?? "Could not save that filter. Try again.");
        return;
      }
      try {
        router.refresh();
      } catch (refreshError) {
        if (isNextRedirectError(refreshError)) throw refreshError;
        setSavedNote("Saved. Reload if the page does not update.");
      }
    });
  }

  function updateWorkspace(workspaceId: string, enabled: boolean) {
    setWorkspaceValues((current) => ({ ...current, [workspaceId]: enabled }));
    const formData = new FormData();
    formData.set("workspaceId", workspaceId);
    formData.set("enabled", String(enabled));
    saveFilter(setCalendarWorkspaceFilterAction, formData);
  }

  function updateBirthdays(show: boolean) {
    setBirthdayValue(show);
    const formData = new FormData();
    formData.set("show", String(show));
    saveFilter(setShowBirthdaysAction, formData);
  }

  return (
    <details className="relative">
      <summary className="tide-btn-secondary cursor-pointer list-none text-sm">
        Filters
      </summary>
      <div className="tide-panel absolute right-0 z-20 mt-2 w-72 space-y-3 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/60">
          Claimed tasks
        </p>
        {workspaces.length > 0 ? (
          workspaces.map((workspace) => (
            <label
              key={workspace.id}
              className="flex items-center gap-2 text-sm text-[#0A3D45]"
            >
              <input
                type="checkbox"
                checked={workspaceValues[workspace.id] ?? true}
                disabled={pending}
                onChange={(e) => updateWorkspace(workspace.id, e.target.checked)}
              />
              <span className="truncate">{workspace.name}</span>
            </label>
          ))
        ) : (
          <p className="text-xs text-[#0A3D45]/55">No workspaces yet.</p>
        )}
        <div className="border-t border-[#0A3D45]/10 pt-3">
          <label className="flex items-center gap-2 text-sm text-[#0A3D45]">
            <input
              type="checkbox"
              checked={birthdayValue}
              disabled={pending}
              onChange={(e) => updateBirthdays(e.target.checked)}
            />
            Show birthdays
          </label>
        </div>
        {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
        {savedNote ? (
          <p className="text-xs text-[#0A3D45]/75">{savedNote}</p>
        ) : null}
      </div>
    </details>
  );
}

function eventDateKey(event: CalendarBoardEvent, timeZone: string) {
  if (!event.allDay && event.startAt) return zonedDayKey(event.startAt, timeZone);
  return dateOnlyKey(event.date);
}

function eventWhen(event: CalendarBoardEvent, timeZone: string) {
  const startDay = eventDateKey(event, timeZone);
  const endDay = eventEndDateKey(event, timeZone);
  const day =
    startDay === endDay
      ? formatDateOnly(startDay)
      : `${formatDateOnly(startDay)} – ${formatDateOnly(endDay)}`;
  const repeat = parseRecurrenceCadence(event.recurrenceCadence);
  const repeatLabel = repeat ? ` · Repeats ${repeat}` : "";
  if (event.allDay || !event.startAt || !event.endAt) {
    return `${day} · All day${repeatLabel}`;
  }
  return `${day} · ${formatClock(event.startAt, timeZone)}–${formatClock(
    event.endAt,
    timeZone,
  )}${repeatLabel}`;
}

function chipLabel(event: CalendarBoardEvent, timeZone: string) {
  if (event.allDay || !event.startAt) return event.title;
  return `${formatClock(event.startAt, timeZone)} ${event.title}`;
}

function shiftEventToDay(
  event: CalendarBoardEvent,
  toDay: string,
  timeZone: string,
): CalendarBoardEvent {
  const fromDay = eventDateKey(event, timeZone);
  const delta =
    Math.round(
      (Date.parse(`${toDay}T12:00:00.000Z`) - Date.parse(`${fromDay}T12:00:00.000Z`)) /
        86_400_000,
    ) || 0;
  const shifted = shiftSpanByDays(event, delta, timeZone);
  const iso = (value: Date | string) =>
    typeof value === "string" ? value : value.toISOString();
  return {
    ...event,
    date: iso(shifted.date),
    endDate: shifted.endDate == null ? null : iso(shifted.endDate),
    startAt: shifted.startAt == null ? null : iso(shifted.startAt),
    endAt: shifted.endAt == null ? null : iso(shifted.endAt),
  };
}

function expansionRange(
  view: View,
  month: Date,
  focusedDate: string | null,
  timeZone: string,
) {
  const today = zonedDayKey(new Date(), timeZone);
  if (view === "day" && focusedDate) {
    return { start: focusedDate, end: focusedDate };
  }
  if (view === "week") {
    const anchor = focusedDate
      ? new Date(`${focusedDate}T12:00:00`)
      : new Date(`${today}T12:00:00`);
    return {
      start: format(startOfWeek(anchor), "yyyy-MM-dd"),
      end: format(endOfWeek(anchor), "yyyy-MM-dd"),
    };
  }
  if (view === "month") {
    return {
      start: format(startOfWeek(startOfMonth(month)), "yyyy-MM-dd"),
      end: format(endOfWeek(endOfMonth(month)), "yyyy-MM-dd"),
    };
  }
  return { start: addCalendarDays(today, -60), end: addCalendarDays(today, 400) };
}

function EventRow({
  event,
  expanded,
  focused,
  canEditWorkspace,
  seriesEvent,
  onToggle,
}: {
  event: CalendarBoardEvent;
  expanded: boolean;
  focused: boolean;
  canEditWorkspace: boolean;
  seriesEvent?: CalendarBoardEvent;
  onToggle: () => void;
}) {
  const timeZone = useCalendarTimeZone();
  const [editing, setEditing] = useState(false);
  const canEdit =
    event.kind === "personal" ||
    (event.kind === "workspace" && canEditWorkspace);

  const meta = KIND_META[event.kind];

  return (
    <li
      id={`calendar-event-${event.id}`}
      className={`tide-panel calendar-event-row relative overflow-hidden pl-1 transition ${
        focused ? "ring-2 ring-[#3DBEAB]/60" : ""
      }`}
    >
      <span
        className={`absolute inset-y-0 left-0 w-1 ${meta.bar}`}
        aria-hidden
      />
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-4 text-left"
        aria-expanded={expanded}
      >
        <span
          className={`text-sm text-[#0A3D45]/55 transition ${
            expanded ? "rotate-90" : ""
          }`}
          aria-hidden
        >
          ▶
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-[#0A3D45]">
            {event.title}
          </span>
          <span className="block text-sm text-[#0A3D45]/60">
            {eventWhen(event, timeZone)}
          </span>
        </span>
        <span
          className={`hidden rounded-md px-2 py-1 text-[10px] font-semibold uppercase tracking-wide sm:inline ${meta.chip}`}
        >
          {meta.label}
        </span>
      </button>

      {expanded ? (
        <div className="border-t border-[#0A3D45]/10 px-4 py-4 pl-11">
          {editing && canEdit ? (
            <EventForm
              action={
                event.kind === "personal"
                  ? updatePersonalEventAction
                  : updateWorkspaceEventAction
              }
              event={event}
              seriesEvent={seriesEvent}
              onSaved={() => setEditing(false)}
            />
          ) : (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/50">
                {event.sourceLabel}
              </p>
              <p className="mt-2 whitespace-pre-wrap text-sm text-[#0A3D45]/75">
                {event.description || "No additional details."}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-4">
                {event.href ? (
                  <Link href={event.href} className="tide-btn-secondary text-sm">
                    {event.kind === "payment" ? "Open billing" : "Open task"}
                  </Link>
                ) : null}
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="text-sm font-semibold text-[#0A3D45]"
                  >
                    Edit
                  </button>
                ) : null}
                {event.kind === "personal" ? (
                  <QuickActionForm
                    action={hidePersonalEventAction}
                    eventId={event.recordId}
                    label="Hide"
                    hidden
                  />
                ) : null}
                {event.kind === "personal" ? (
                  <QuickActionForm
                    action={deletePersonalEventAction}
                    eventId={event.recordId}
                    label="Delete"
                    danger
                  />
                ) : null}
                {event.kind === "workspace" && canEditWorkspace ? (
                  <QuickActionForm
                    action={deleteWorkspaceEventAction}
                    eventId={event.recordId}
                    label="Delete"
                    danger
                  />
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}
    </li>
  );
}

const CALENDAR_PREFS_KEY = "rowgon.calendar.prefs";

type CalendarPrefs = {
  scope?: Scope;
  view?: View | "list";
  workspaceIds?: string[];
};

function readCalendarPrefs(): CalendarPrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CALENDAR_PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as CalendarPrefs;
  } catch {
    return {};
  }
}

function writeCalendarPrefs(prefs: CalendarPrefs) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CALENDAR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore quota / private mode */
  }
}

export function CalendarBoard({
  events,
  hiddenEvents = [],
  initialScope,
  initialView,
  selectedWorkspaceId,
  selectedWorkspaceIds,
  showBirthdays,
  workspaces,
  timeZone,
}: {
  events: CalendarBoardEvent[];
  hiddenEvents?: CalendarBoardEvent[];
  initialScope: Scope;
  initialView: View;
  selectedWorkspaceId: string | null;
  selectedWorkspaceIds?: string[];
  showBirthdays: boolean;
  workspaces: CalendarWorkspace[];
  timeZone: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeView: View = parseCalendarView(
    searchParams.get("view"),
    initialView,
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [focusedDate, setFocusedDate] = useState<string | null>(null);
  const [month, setMonth] = useState(() =>
    startOfMonth(new Date(`${zonedDayKey(new Date(), timeZone)}T12:00:00`)),
  );
  const [localEvents, setLocalEvents] = useState(events);
  const [dragOverDay, setDragOverDay] = useState<string | null>(null);
  const [dragError, setDragError] = useState<string | null>(null);
  const [dndPending, startDndTransition] = useTransition();

  const activeKinds = useMemo(
    () => parseActiveKinds(searchParams.get("kinds")),
    [searchParams],
  );

  const eventsKey = events.map((e) => `${e.id}:${e.date}`).join("|");
  useEffect(() => {
    setLocalEvents(events);
  }, [events, eventsKey]);
  const selectedWorkspace = workspaces.find(
    (workspace) => workspace.id === selectedWorkspaceId,
  );
  const canAdd =
    initialScope === "personal" ||
    (initialScope === "workspace" && Boolean(selectedWorkspace?.canEdit));

  useEffect(() => {
    if (!expandedId) return;
    document
      .getElementById(`calendar-event-${expandedId}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [expandedId, activeView]);

  const visibleEvents = useMemo(
    () => localEvents.filter((event) => activeKinds.includes(event.kind)),
    [localEvents, activeKinds],
  );

  const range = useMemo(
    () => expansionRange(activeView, month, focusedDate, timeZone),
    [activeView, month, focusedDate, timeZone],
  );

  const expandedEvents = useMemo(() => {
    const rows: CalendarBoardEvent[] = [];
    for (const event of visibleEvents) {
      rows.push(
        ...expandEventOccurrences(event, timeZone, range.start, range.end),
      );
    }
    return rows;
  }, [visibleEvents, timeZone, range.start, range.end]);

  const eventsByDay = useMemo(() => {
    const grouped = new Map<string, CalendarBoardEvent[]>();
    for (const event of expandedEvents) {
      for (const key of eventSpanDayKeys(event, timeZone)) {
        grouped.set(key, [...(grouped.get(key) ?? []), event]);
      }
    }
    return grouped;
  }, [expandedEvents, timeZone]);

  function seriesFor(event: CalendarBoardEvent) {
    return localEvents.find(
      (row) =>
        row.id === (event.seriesId ?? event.recordId) ||
        row.recordId === event.recordId,
    );
  }

  function moveEvent(eventId: string, toDay: string) {
    const event =
      expandedEvents.find((e) => e.id === eventId) ??
      localEvents.find((e) => e.id === eventId);
    if (!event || !event.canMove) return;
    if (event.kind === "birthday" || event.kind === "payment") return;
    const series = localEvents.find(
      (row) => row.id === (event.seriesId ?? event.recordId) || row.recordId === event.recordId,
    );
    const fromDay = eventDateKey(event, timeZone);
    if (fromDay === toDay) return;
    const seriesFrom = series ? eventDateKey(series, timeZone) : fromDay;
    const seriesTo = seriesStartAfterOccurrenceDrag({
      seriesStart: seriesFrom,
      occurrenceStart: fromDay,
      toDay,
    });
    const recurring = Boolean(
      series && parseRecurrenceCadence(series.recurrenceCadence),
    );
    void commitCalendarSeriesDrag({
      recurring,
      confirm: () =>
        window.confirm(
          "This moves the whole series. Move every occurrence by the same number of days?",
        ),
      apply: async () => {
        const prev = localEvents;
        setDragError(null);
        setLocalEvents((list) =>
          list.map((e) =>
            e.recordId === event.recordId && e.kind === event.kind
              ? shiftEventToDay(e, seriesTo, timeZone)
              : e,
          ),
        );

        startDndTransition(async () => {
          try {
            const result = await moveCalendarItemAction(
              event.kind as "personal" | "task" | "workspace",
              event.recordId,
              seriesTo,
            );
            if (!result.ok) {
              setLocalEvents(prev);
              setDragError(result.error);
              return;
            }
            try {
              router.refresh();
            } catch {
              setDragError("Saved. Reload if the page does not update.");
            }
          } catch (error) {
            if (isNextRedirectError(error)) throw error;
            setLocalEvents(prev);
            setDragError("Could not move that event. Try again.");
          }
        });
      },
    });
  }

  const monthDays = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(startOfMonth(month)),
        end: endOfWeek(endOfMonth(month)),
      }),
    [month],
  );

  const todayKey = zonedDayKey(new Date(), timeZone);
  const weekAnchorKey = focusedDate ?? todayKey;
  const weekAnchor = new Date(`${weekAnchorKey}T12:00:00`);
  const weekDays = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(new Date(`${weekAnchorKey}T12:00:00`)),
        end: endOfWeek(new Date(`${weekAnchorKey}T12:00:00`)),
      }),
    [weekAnchorKey],
  );
  const dayKey = weekAnchorKey;

  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const initialIds =
    selectedWorkspaceIds && selectedWorkspaceIds.length > 0
      ? selectedWorkspaceIds
      : selectedWorkspaceId
        ? [selectedWorkspaceId]
        : workspaces[0]
          ? [workspaces[0].id]
          : [];
  const [checkedWorkspaceIds, setCheckedWorkspaceIds] = useState<string[]>(initialIds);
  const prefsRestored = useRef(false);

  useEffect(() => {
    if (prefsRestored.current) return;
    prefsRestored.current = true;
    const prefs = readCalendarPrefs();
    const hasView = searchParams.has("view");
    const hasScope = searchParams.has("scope");
    const hasIds =
      searchParams.has("workspaceIds") || searchParams.has("workspaceId");
    const next = new URLSearchParams(searchParams.toString());
    let changed = false;
    if (!hasView) {
      next.set("view", parseCalendarView(prefs.view, "month"));
      changed = true;
    }
    if (!hasScope && prefs.scope) {
      next.set("scope", prefs.scope);
      changed = true;
    }
    if (!hasIds && prefs.workspaceIds && prefs.workspaceIds.length > 0) {
      const allowed = prefs.workspaceIds.filter((id) =>
        workspaces.some((workspace) => workspace.id === id),
      );
      if (allowed.length > 0) {
        next.set("workspaceIds", allowed.join(","));
        next.delete("workspaceId");
        changed = true;
      }
    }
    if (changed) {
      router.replace(`${pathname}?${next.toString()}`);
    }
  }, [pathname, router, searchParams, workspaces]);

  useEffect(() => {
    setCheckedWorkspaceIds(initialIds);
  }, [initialIds.join(",")]);

  function persistPrefs(partial: CalendarPrefs) {
    const current = readCalendarPrefs();
    writeCalendarPrefs({ ...current, ...partial });
  }

  function updateUrl(
    values: Partial<{
      scope: Scope;
      view: View;
      workspaceId: string;
      workspaceIds: string[];
      kinds: CalendarKind[] | null;
    }>,
  ) {
    const next = new URLSearchParams(searchParams.toString());
    if (values.scope) {
      next.set("scope", values.scope);
      if (values.scope === "personal") {
        next.delete("workspaceId");
        next.delete("workspaceIds");
      }
    }
    if (values.view) next.set("view", values.view);
    if (values.kinds !== undefined) {
      if (
        values.kinds === null ||
        values.kinds.length === ALL_KINDS.length
      ) {
        next.delete("kinds");
      } else {
        next.set("kinds", values.kinds.join(","));
      }
    }
    if (values.workspaceIds) {
      next.set("scope", "workspace");
      next.delete("workspaceId");
      if (values.workspaceIds.length > 0) {
        next.set("workspaceIds", values.workspaceIds.join(","));
      } else {
        next.delete("workspaceIds");
      }
    } else if (values.workspaceId) {
      next.set("scope", "workspace");
      next.set("workspaceIds", values.workspaceId);
      next.delete("workspaceId");
    }
    persistPrefs({
      scope: (values.scope as Scope | undefined) ?? (next.get("scope") as Scope | null) ?? initialScope,
      view: (values.view as View | undefined) ?? (next.get("view") as View | null) ?? initialView,
      workspaceIds: values.workspaceIds
        ?? (next.get("workspaceIds")?.split(",").filter(Boolean) ?? undefined),
    });
    router.push(`${pathname}?${next.toString()}`);
  }

  function toggleKindFilter(kind: CalendarKind) {
    updateUrl({ kinds: toggleKind(activeKinds, kind) });
  }

  function chooseView(view: View) {
    if (view === "day" && !focusedDate) {
      setFocusedDate(todayKey);
    }
    updateUrl({ view });
  }

  function applyWorkspaceSelection(ids: string[]) {
    const unique = [...new Set(ids)].filter((id) =>
      workspaces.some((workspace) => workspace.id === id),
    );
    setCheckedWorkspaceIds(unique);
    updateUrl({ workspaceIds: unique });
  }

  function focusDay(dayKey: string, dayEvents: CalendarBoardEvent[]) {
    setFocusedDate(dayKey);
    setExpandedId(dayEvents[0]?.id ?? null);
  }

  return (
    <CalendarTimeZone.Provider value={timeZone}>
    <main className="mx-auto max-w-6xl px-4 py-10">
      <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
        <div>
          <h1 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
            Calendar
            <PageInfoTip text="Keep claimed work, plans, shared birthdays, and the next payment on one tide chart." />
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-full border border-[#0A3D45]/15 bg-white/50 p-1">
            {CALENDAR_VIEWS.map((view) => (
              <button
                key={view}
                type="button"
                onClick={() => chooseView(view)}
                className={`rounded-full px-3 py-2 text-sm font-semibold capitalize sm:px-4 ${
                  activeView === view
                    ? "bg-[#0A3D45] text-white"
                    : "text-[#0A3D45]/70"
                }`}
              >
                {view}
              </button>
            ))}
          </div>
          {initialScope === "personal" ? (
            <>
              <HiddenEventsPanel events={hiddenEvents} />
              <PersonalFilters
                key={`${showBirthdays}:${workspaces
                  .map((workspace) => `${workspace.id}:${workspace.filterEnabled}`)
                  .join(",")}`}
                workspaces={workspaces}
                showBirthdays={showBirthdays}
              />
            </>
          ) : null}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Event kinds">
        {ALL_KINDS.map((kind) => {
          const on = activeKinds.includes(kind);
          const meta = KIND_META[kind];
          return (
            <button
              key={kind}
              type="button"
              onClick={() => toggleKindFilter(kind)}
              aria-pressed={on}
              title={
                on
                  ? `Hide ${meta.label.toLowerCase()} events`
                  : `Show ${meta.label.toLowerCase()} events`
              }
              className={`inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold transition ${
                on
                  ? "bg-[#0A3D45] text-[#E8F7F6]"
                  : "bg-white/55 text-[#0A3D45]/55 hover:bg-white/80"
              }`}
            >
              <span
                className={`h-2.5 w-2.5 rounded-full ${meta.bar} ${
                  on ? "" : "opacity-40"
                }`}
              />
              {meta.label}
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <div className="flex rounded-full border border-[#0A3D45]/15 bg-white/50 p-1">
          <button
            type="button"
            onClick={() => updateUrl({ scope: "personal" })}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${
              initialScope === "personal"
                ? "bg-[#0A3D45] text-white"
                : "text-[#0A3D45]/70"
            }`}
          >
            Personal
          </button>
          <button
            type="button"
            disabled={workspaces.length === 0}
            onClick={() => {
              const ids =
                checkedWorkspaceIds.length > 0
                  ? checkedWorkspaceIds
                  : workspaces[0]
                    ? [workspaces[0].id]
                    : [];
              if (ids.length > 0) updateUrl({ workspaceIds: ids });
            }}
            className={`rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-40 ${
              initialScope === "workspace"
                ? "bg-[#0A3D45] text-white"
                : "text-[#0A3D45]/70"
            }`}
          >
            Workspace
          </button>
        </div>
        <p className="text-sm text-[#0A3D45]/65">
          {initialScope === "personal"
            ? "Personal shows your events, task due dates, birthdays, and payments."
            : "Workspace shows events and tasks for the workspaces you select."}
        </p>
        {initialScope === "workspace" && workspaces.length > 0 ? (
          <div className="relative">
            <button
              type="button"
              className="tide-input max-w-xs text-left text-sm"
              aria-expanded={workspaceMenuOpen}
              onClick={() => setWorkspaceMenuOpen((open) => !open)}
            >
              {checkedWorkspaceIds.length === workspaces.length
                ? "All workspaces"
                : checkedWorkspaceIds.length === 0
                  ? "Select workspaces"
                  : `${checkedWorkspaceIds.length} workspace${checkedWorkspaceIds.length === 1 ? "" : "s"}`}
            </button>
            {workspaceMenuOpen ? (
              <div className="tide-panel absolute left-0 z-30 mt-2 w-72 space-y-2 p-3 shadow-lg">
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="text-xs font-semibold text-[#0A3D45] underline-offset-2 hover:underline"
                    onClick={() =>
                      applyWorkspaceSelection(workspaces.map((workspace) => workspace.id))
                    }
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    className="text-xs font-semibold text-[#0A3D45]/70 underline-offset-2 hover:underline"
                    onClick={() => applyWorkspaceSelection([])}
                  >
                    Unselect all
                  </button>
                </div>
                <ul className="max-h-64 space-y-1 overflow-y-auto">
                  {workspaces.map((workspace) => {
                    const checked = checkedWorkspaceIds.includes(workspace.id);
                    return (
                      <li key={workspace.id}>
                        <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm text-[#0A3D45] hover:bg-[#0A3D45]/5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...checkedWorkspaceIds, workspace.id]
                                : checkedWorkspaceIds.filter((id) => id !== workspace.id);
                              applyWorkspaceSelection(next);
                            }}
                          />
                          <span className="truncate">{workspace.name}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {canAdd ? (
        <details className="tide-panel mt-6 p-5">
          <summary className="cursor-pointer font-semibold text-[#0A3D45]">
            Add event
          </summary>
          <div className="mt-4 border-t border-[#0A3D45]/10 pt-4">
            <EventForm
              key={`${initialScope}:${selectedWorkspaceId ?? "personal"}`}
              action={
                initialScope === "personal"
                  ? createPersonalEventAction
                  : createWorkspaceEventAction
              }
              workspaceId={selectedWorkspaceId}
              defaultDate={focusedDate ?? todayKey}
            />
          </div>
        </details>
      ) : initialScope === "workspace" ? (
        <p className="mt-6 text-sm text-[#0A3D45]/65">
          Workspace editors and owners can add and change calendar events.
        </p>
      ) : null}

      {activeView === "month" ? (
        <section className="tide-panel mt-8 overflow-hidden p-3 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setMonth((current) => subMonths(current, 1))}
              className="tide-btn-secondary text-sm"
              aria-label="Previous month"
            >
              ←
            </button>
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {format(month, "MMMM yyyy")}
            </h2>
            <button
              type="button"
              onClick={() => setMonth((current) => addMonths(current, 1))}
              className="tide-btn-secondary text-sm"
              aria-label="Next month"
            >
              →
            </button>
          </div>
          <p className="mb-3 text-xs text-[#0A3D45]/55">
            Drag personal, task, or workspace items onto another day
            {dndPending ? " · Saving…" : ""}.
          </p>
          {dragError ? (
            <p className="mb-3 text-xs text-[#9b2f22]">{dragError}</p>
          ) : null}
          <div className="grid grid-cols-7 border-l border-t border-[#0A3D45]/10">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
              <div
                key={day}
                className="border-b border-r border-[#0A3D45]/10 p-2 text-center text-[10px] font-semibold uppercase tracking-wide text-[#0A3D45]/55"
              >
                {day}
              </div>
            ))}
            {monthDays.map((day) => {
              const key = format(day, "yyyy-MM-dd");
              const dayEvents = eventsByDay.get(key) ?? [];
              const isOver = dragOverDay === key;
              return (
                <div
                  key={key}
                  data-day={key}
                  role="button"
                  tabIndex={0}
                  onClick={() => focusDay(key, dayEvents)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      focusDay(key, dayEvents);
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverDay(key);
                  }}
                  onDragLeave={() => {
                    setDragOverDay((cur) => (cur === key ? null : cur));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverDay(null);
                    const eventId = e.dataTransfer.getData("text/calendar-event");
                    if (eventId) moveEvent(eventId, key);
                  }}
                  className={`min-h-24 cursor-pointer border-b border-r border-[#0A3D45]/10 p-2 text-left align-top transition hover:bg-[#3DBEAB]/10 ${
                    isOver ? "bg-[#3DBEAB]/20 ring-1 ring-[#1a7a82]/40" : ""
                  } ${
                    isSameMonth(day, month)
                      ? "calendar-day-cell-current bg-white/25"
                      : "calendar-day-cell-muted bg-[#0A3D45]/[0.025]"
                  } ${focusedDate === key ? "ring-2 ring-[#3DBEAB]/70" : ""}`}
                >
                  <span
                    className={`text-xs font-semibold ${
                      isSameMonth(day, month)
                        ? "text-[#0A3D45]"
                        : "text-[#0A3D45]/35"
                    }`}
                  >
                    {format(day, "d")}
                  </span>
                  <span className="mt-1 block space-y-1">
                    {dayEvents.slice(0, 3).map((event) => {
                      const meta = KIND_META[event.kind];
                      return (
                        <span
                          key={event.id}
                          data-event-id={event.id}
                          draggable={Boolean(event.canMove)}
                          onDragStart={(e) => {
                            if (!event.canMove) return;
                            e.stopPropagation();
                            e.dataTransfer.setData(
                              "text/calendar-event",
                              event.id,
                            );
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          className={`calendar-event-chip block truncate rounded px-1.5 py-1 text-[10px] font-semibold leading-tight ${meta.chip} ${
                            event.canMove
                              ? "cursor-grab active:cursor-grabbing"
                              : ""
                          }`}
                          title={`${meta.label} · ${event.sourceLabel} · ${event.title}${
                            event.canMove ? " · drag to move" : ""
                          }`}
                        >
                          {chipLabel(event, timeZone)}
                        </span>
                      );
                    })}
                    {dayEvents.length > 3 ? (
                      <span className="block text-[10px] text-[#0A3D45]/55">
                        +{dayEvents.length - 3} more
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {activeView === "month" && focusedDate ? (
        <section className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {formatDateOnly(focusedDate)}
            </h2>
            <button
              type="button"
              className="tide-btn-secondary text-sm"
              onClick={() => chooseView("day")}
            >
              Open day
            </button>
          </div>
          <ul className="mt-4 space-y-3">
            {(eventsByDay.get(focusedDate) ?? []).length === 0 ? (
              <li className="text-[#0A3D45]/60">Nothing on this day.</li>
            ) : (
              (eventsByDay.get(focusedDate) ?? []).map((event) => (
                <EventRow
                  key={event.id}
                  event={event}
                  seriesEvent={seriesFor(event)}
                  expanded={expandedId === event.id}
                  focused
                  canEditWorkspace={Boolean(selectedWorkspace?.canEdit)}
                  onToggle={() =>
                    setExpandedId((current) =>
                      current === event.id ? null : event.id,
                    )
                  }
                />
              ))
            )}
          </ul>
        </section>
      ) : null}

      {activeView === "week" ? (
        <section className="tide-panel mt-8 overflow-hidden p-3 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() =>
                setFocusedDate(
                  format(subWeeks(weekAnchor, 1), "yyyy-MM-dd"),
                )
              }
              className="tide-btn-secondary text-sm"
              aria-label="Previous week"
            >
              ←
            </button>
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {format(startOfWeek(weekAnchor), "MMM d")} –{" "}
              {format(endOfWeek(weekAnchor), "MMM d, yyyy")}
            </h2>
            <button
              type="button"
              onClick={() =>
                setFocusedDate(format(addWeeks(weekAnchor, 1), "yyyy-MM-dd"))
              }
              className="tide-btn-secondary text-sm"
              aria-label="Next week"
            >
              →
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-7">
            {weekDays.map((day) => {
              const key = format(day, "yyyy-MM-dd");
              const dayEvents = eventsByDay.get(key) ?? [];
              return (
                <div
                  key={key}
                  data-day={key}
                  className={`min-h-32 rounded-xl border border-[#0A3D45]/10 p-2 ${
                    focusedDate === key ? "ring-2 ring-[#3DBEAB]/70" : "bg-white/25"
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverDay(key);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverDay(null);
                    const eventId = e.dataTransfer.getData("text/calendar-event");
                    if (eventId) moveEvent(eventId, key);
                  }}
                >
                  <button
                    type="button"
                    className="text-left text-xs font-semibold text-[#0A3D45]"
                    onClick={() => {
                      setFocusedDate(key);
                      chooseView("day");
                    }}
                  >
                    {format(day, "EEE d")}
                  </button>
                  <div className="mt-2 space-y-1">
                    {dayEvents.map((event) => {
                      const meta = KIND_META[event.kind];
                      return (
                        <button
                          key={event.id}
                          type="button"
                          data-event-id={event.id}
                          draggable={Boolean(event.canMove)}
                          onDragStart={(e) => {
                            if (!event.canMove) return;
                            e.dataTransfer.setData("text/calendar-event", event.id);
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onClick={() => {
                            setFocusedDate(key);
                            setExpandedId(event.id);
                          }}
                          className={`calendar-event-chip block w-full truncate rounded px-1.5 py-1 text-left text-[10px] font-semibold ${meta.chip}`}
                          title={`${meta.label} · ${chipLabel(event, timeZone)}`}
                        >
                          {chipLabel(event, timeZone)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {focusedDate ? (
            <ul className="mt-4 space-y-3">
              {(eventsByDay.get(focusedDate) ?? []).map((event) => (
                <EventRow
                  key={event.id}
                  event={event}
                  seriesEvent={seriesFor(event)}
                  expanded={expandedId === event.id}
                  focused
                  canEditWorkspace={Boolean(selectedWorkspace?.canEdit)}
                  onToggle={() =>
                    setExpandedId((current) =>
                      current === event.id ? null : event.id,
                    )
                  }
                />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {activeView === "day" ? (
        <section className="mt-8">
          <div className="mb-4 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setFocusedDate(addCalendarDays(dayKey, -1))}
              className="tide-btn-secondary text-sm"
              aria-label="Previous day"
            >
              ←
            </button>
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {formatDateOnly(dayKey)}
            </h2>
            <button
              type="button"
              onClick={() => setFocusedDate(addCalendarDays(dayKey, 1))}
              className="tide-btn-secondary text-sm"
              aria-label="Next day"
            >
              →
            </button>
          </div>
          <ul className="space-y-3">
            {(eventsByDay.get(dayKey) ?? []).length === 0 ? (
              <li className="text-[#0A3D45]/60">Nothing on this day.</li>
            ) : (
              (eventsByDay.get(dayKey) ?? []).map((event) => (
                <EventRow
                  key={event.id}
                  event={event}
                  seriesEvent={seriesFor(event)}
                  expanded={expandedId === event.id}
                  focused
                  canEditWorkspace={Boolean(selectedWorkspace?.canEdit)}
                  onToggle={() =>
                    setExpandedId((current) =>
                      current === event.id ? null : event.id,
                    )
                  }
                />
              ))
            )}
          </ul>
        </section>
      ) : null}

      {activeView === "agenda" ? (
        <section className="mt-8">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            {initialScope === "personal"
              ? "Your agenda"
              : selectedWorkspace?.name ?? "Workspace agenda"}
          </h2>
          {expandedEvents.length === 0 ? (
            <p className="mt-4 text-[#0A3D45]/60">
              {localEvents.length === 0
                ? "Nothing on the tide chart yet."
                : "Nothing in the selected kinds yet."}
            </p>
          ) : (
            <div className="mt-4 space-y-6">
              {[...eventsByDay.entries()]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, dayEvents]) => (
                  <div key={key}>
                    <h3 className="text-sm font-semibold text-[#0A3D45]/70">
                      {formatDateOnly(key)}
                    </h3>
                    <ul className="mt-2 space-y-3">
                      {dayEvents.map((event) => (
                        <EventRow
                          key={`${key}:${event.id}`}
                          event={event}
                          seriesEvent={seriesFor(event)}
                          expanded={expandedId === event.id}
                          focused={focusedDate === key}
                          canEditWorkspace={Boolean(selectedWorkspace?.canEdit)}
                          onToggle={() =>
                            setExpandedId((current) =>
                              current === event.id ? null : event.id,
                            )
                          }
                        />
                      ))}
                    </ul>
                  </div>
                ))}
            </div>
          )}
        </section>
      ) : null}
    </main>
    </CalendarTimeZone.Provider>
  );
}
