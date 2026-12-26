"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { format } from "date-fns";
import { useRouter } from "next/navigation";
import { SoftNavLink } from "@/app/components/soft-nav";
import { InlineActionForm } from "@/app/components/forms";
import { MenuSurface, menuItemClass } from "@/app/components/menu-surface";
import { blinkRing } from "@/app/components/onboarding-prompt";
import { useWorkspaceOnboarding } from "@/app/components/workspace-onboarding-context";
import {
  TaskUrgencyEdge,
  UrgencyChips,
  type UrgencyChipPrefs,
} from "@/app/components/task-ui";
import { AddTaskTagsForm } from "@/app/components/add-task-tags-form";
import { SendBackTaskControl } from "@/app/components/send-back-task-control";
import { UnclaimTaskControl } from "@/app/components/unclaim-task-control";
import {
  addChecklistItemAction,
  assignTaskAction,
  removeTaskTagAction,
  claimTaskAction,
  completeOwnTaskAction,
  completeTaskAction,
  deleteTaskAction,
  forceUnclaimTaskAction,
  moveTaskToFolderAction,
  reopenCompletedTaskAction,
  reviewTaskAction,
  toggleChecklistItemAction,
  updateTaskAction,
} from "@/app/actions/tasks";
import { personLabel } from "@/lib/utils";
import { canCompleteOwnTask } from "@/lib/task-complete";
import type { Role } from "@/generated/prisma/client";
import { loadTaskDetailAction } from "@/app/actions/task-detail";
import { markTaskDiscussionReadAction } from "@/app/actions/task-comments";
import {
  TaskDiscussion,
  type TaskCommentView,
} from "@/app/components/task-discussion";
import type { FolderMoveOption } from "@/lib/folder-tree";
import type { TaskPriority, TaskStatus } from "@/generated/prisma/client";
import { PRIORITY_LABELS, TASK_PRIORITIES } from "@/lib/urgency";
import { dateOnlyKey, formatDateOnly } from "@/lib/calendar-date";
import { publishTaskLiveUpdate } from "@/lib/task-live-update";
import { showAppToast } from "@/app/components/app-toast";

type Person = {
  id: string;
  username: string;
  nickname: string | null;
};

type TagLink = {
  tagId: string;
  tag: { name: string; isPublic: boolean };
};

export type AssignableMember = {
  id: string;
  username: string;
};

export type WorkspaceTaskData = {
  id: string;
  name: string;
  description: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate: Date | null;
  createdAt: Date;
  completedAt: Date | null;
  folderId: string;
  assigneeId: string | null;
  completionComment: string | null;
  lastUnclaimReason: string | null;
  lastUnclaimWorkNote: string | null;
  lastSendBackReason: string | null;
  recurrenceCadence: string | null;
  assignee: Person | null;
  lastUnclaimedBy: Person | null;
  lastSentBackBy: Person | null;
  folder: { id: string; name: string } | null;
  tags: TagLink[];
  checklistItems: { id: string; label: string; done: boolean }[];
  activities: { id: string; message: string; createdAt: Date | string; type: string }[];
  /** False until checklist and history are loaded for an expanded row. */
  detailsLoaded?: boolean;
  unreadDiscussion?: boolean;
  createdById?: string;
  canClaimFolder?: boolean;
  canAdminFolder?: boolean;
  canReviewFolder?: boolean;
  canEditTask?: boolean;
};

function dueInputValue(due: Date | string | null) {
  if (!due) return "";
  return dateOnlyKey(due);
}

function TaskEditorMenu({
  workspaceId,
  task,
  highlightMenu = false,
  moveOptions = [],
  canEditTask = false,
  canDeleteTask = false,
  canManageTask = false,
  canForceUnclaim = false,
}: {
  workspaceId: string;
  task: WorkspaceTaskData;
  /** Blink the ⋮ during onboarding until the user opens it. */
  highlightMenu?: boolean;
  moveOptions?: FolderMoveOption[];
  canEditTask?: boolean;
  canDeleteTask?: boolean;
  canManageTask?: boolean;
  canForceUnclaim?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<
    "menu" | "edit" | "forceUnclaim" | "move" | "confirmDelete"
  >("menu");
  const [name, setName] = useState(task.name);
  const [description, setDescription] = useState(task.description);
  const [priority, setPriority] = useState<TaskPriority>(task.priority);
  const [dueDate, setDueDate] = useState(dueInputValue(task.dueDate));
  const [reason, setReason] = useState("");
  const [workNote, setWorkNote] = useState("");
  const [moveFolderId, setMoveFolderId] = useState(task.folderId);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const { active, step, completeOnboarding } = useWorkspaceOnboarding();

  useEffect(() => {
    setName(task.name);
    setDescription(task.description);
    setPriority(task.priority);
    setDueDate(dueInputValue(task.dueDate));
    setMoveFolderId(task.folderId);
  }, [task.name, task.description, task.priority, task.dueDate, task.folderId]);

  function close() {
    setOpen(false);
    setPanel("menu");
    setError(null);
    setReason("");
    setWorkNote("");
    setMoveFolderId(task.folderId);
  }

  function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      fd.set("name", name.trim());
      fd.set("description", description.trim());
      fd.set("priority", priority);
      fd.set("dueDate", dueDate);
      const result = await updateTaskAction(null, fd);
      if (!result || !result.ok) {
        const message = result?.error ?? "Couldn’t update that task.";
        setError(message);
        showAppToast(message, "error");
        return;
      }
      publishTaskLiveUpdate({
        workspaceId,
        taskId: task.id,
        name: name.trim(),
      });
      showAppToast("Task updated.");
      close();
      router.refresh();
    });
  }

  function forceUnclaim(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      fd.set("reason", reason.trim());
      fd.set("workNote", workNote.trim());
      const result = await forceUnclaimTaskAction(null, fd);
      if (!result || !result.ok) {
        setError(result?.error ?? "Couldn’t save that change.");
        return;
      }
      close();
      router.refresh();
    });
  }

  function removeTask() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      try {
        const result = await deleteTaskAction(null, fd);
        if (!result || !result.ok) {
          setError(result?.error ?? "Couldn’t delete that task.");
          return;
        }
      } catch {
        setError("Couldn’t delete that task.");
        return;
      }
      close();
      window.dispatchEvent(
        new CustomEvent("rowgon-task-deleted", {
          detail: { taskId: task.id, workspaceId, name: task.name },
        }),
      );
      router.refresh();
    });
  }

  function saveMove(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      fd.set("folderId", moveFolderId);
      const result = await moveTaskToFolderAction(null, fd);
      if (!result || !result.ok) {
        setError(result?.error ?? "Couldn’t save that change.");
        return;
      }
      close();
      router.refresh();
    });
  }

  const taskMoveChoices = moveOptions.filter((opt) => opt.id !== null);

  return (
    <MenuSurface
      open={open}
      onClose={close}
      widthClass="w-72"
      trigger={({ ref }) => (
        <button
          ref={ref}
          type="button"
          aria-label="Task options"
          aria-expanded={open}
          data-onboarding={highlightMenu ? "task-menu" : undefined}
          className={`rounded-md px-1.5 py-0.5 text-[#0A3D45]/70 transition hover:bg-[#0A3D45]/8 hover:text-[#0A3D45] ${blinkRing(highlightMenu)}`}
          onClick={() => {
            setOpen((v) => !v);
            setPanel("menu");
            setError(null);
            if (active && step === "task-menu-info") {
              completeOnboarding();
            }
          }}
        >
          ···
        </button>
      )}
    >
      {panel === "menu" ? (
        <>
          {canEditTask ? (
          <button
            type="button"
            role="menuitem"
            className={menuItemClass()}
            onClick={() => setPanel("edit")}
          >
            Rename / modify
          </button>
          ) : null}
          {canManageTask && taskMoveChoices.length > 0 ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass()}
              onClick={() => {
                setMoveFolderId(task.folderId);
                setPanel("move");
              }}
            >
              Move…
            </button>
          ) : null}
          {canForceUnclaim ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass(true)}
              onClick={() => setPanel("forceUnclaim")}
            >
              Force unclaim
            </button>
          ) : null}
          {canDeleteTask ? (
          <button
            type="button"
            role="menuitem"
            className={menuItemClass(true)}
            disabled={pending}
            onClick={() => {
              setError(null);
              setPanel("confirmDelete");
            }}
          >
            Delete
          </button>
          ) : null}
          {error ? (
            <p className="px-3 py-2 text-xs text-[#9b2f22]">{error}</p>
          ) : null}
        </>
      ) : null}

      {panel === "confirmDelete" ? (
        <div className="space-y-2 px-3 py-2">
          <p className="text-xs font-semibold text-[#0A3D45]">
            Delete task “{task.name}”?
          </p>
          <p className="text-xs text-[#0A3D45]/65">
            It leaves every task list. You can undo this for a few seconds.
          </p>
          {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              className="tide-btn-secondary text-xs"
              disabled={pending}
              onClick={() => {
                setPanel("menu");
                setError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="tide-btn-primary text-xs"
              disabled={pending}
              onClick={removeTask}
            >
              {pending ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      ) : null}

      {panel === "move" ? (
        <form className="space-y-2 px-3 py-2" onSubmit={saveMove}>
          <p className="text-xs font-semibold text-[#0A3D45]">Move to folder</p>
          <select
            value={moveFolderId}
            onChange={(e) => setMoveFolderId(e.target.value)}
            className="tide-input w-full text-sm"
            aria-label="Destination folder"
            required
          >
            {taskMoveChoices.map((opt) => (
              <option key={opt.id!} value={opt.id!}>
                {opt.label}
              </option>
            ))}
          </select>
          {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              disabled={pending || !moveFolderId}
              className="tide-btn-secondary !px-2.5 !py-1 text-xs disabled:opacity-50"
            >
              {pending ? "Moving…" : "Move"}
            </button>
            <button
              type="button"
              className="text-xs text-[#0A3D45]/55"
              onClick={() => {
                setError(null);
                setPanel("menu");
              }}
            >
              Back
            </button>
          </div>
        </form>
      ) : null}

      {panel === "edit" ? (
        <form className="space-y-2 px-3 py-2" onSubmit={saveEdit}>
          <p className="text-xs font-semibold text-[#0A3D45]">Edit task</p>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="tide-input w-full text-sm"
            placeholder="Task Name"
            required
            autoFocus
          />
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="tide-input min-h-[4rem] w-full text-sm"
            placeholder="Description"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as TaskPriority)}
            className="tide-input w-full text-sm"
          >
            {TASK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="tide-input w-full text-sm"
          />
          {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              className="text-xs text-[#0A3D45]/60"
              onClick={() => setPanel("menu")}
            >
              Back
            </button>
            <button
              type="submit"
              disabled={pending}
              className="text-xs font-semibold text-[#0A3D45]"
            >
              Save
            </button>
          </div>
        </form>
      ) : null}

      {panel === "forceUnclaim" ? (
        <form className="space-y-2 px-3 py-2" onSubmit={forceUnclaim}>
          <p className="text-xs font-semibold text-[#0A3D45]">Force unclaim</p>
          <p className="text-[11px] text-[#0A3D45]/60">
            Removes{" "}
            {task.assignee ? personLabel(task.assignee) : "the assignee"} and
            returns the task to open.
          </p>
          <input
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="tide-input w-full text-sm"
            placeholder="Reason"
            autoFocus
          />
          <textarea
            value={workNote}
            onChange={(e) => setWorkNote(e.target.value)}
            className="tide-input min-h-[3.5rem] w-full text-sm"
            placeholder="Optional notes for the next person"
          />
          {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              className="text-xs text-[#0A3D45]/60"
              onClick={() => setPanel("menu")}
            >
              Back
            </button>
            <button
              type="submit"
              disabled={pending}
              className="text-xs font-semibold text-[#9b2f22]"
            >
              Confirm
            </button>
          </div>
        </form>
      ) : null}
    </MenuSurface>
  );
}


function TaskTagChip({
  workspaceId,
  taskId,
  tagId,
  name,
  isPublic,
  canRemove,
}: {
  workspaceId: string;
  taskId: string;
  tagId: string;
  name: string;
  isPublic: boolean;
  canRemove: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (!canRemove) {
    return (
      <span className="rounded-md bg-[#1a7a82]/10 px-2 py-0.5 text-xs text-[#0A3D45]">
        #{name}
        {!isPublic ? " (private)" : ""}
      </span>
    );
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        className="rounded-md bg-[#1a7a82]/10 px-2 py-0.5 text-xs text-[#0A3D45] transition hover:bg-[#1a7a82]/18"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        #{name}
        {!isPublic ? " (private)" : ""}
      </button>
      {open ? (
        <span className="absolute left-0 top-full z-20 mt-1 w-40 rounded-md border border-[color:var(--panel-border)] bg-[color:var(--menu-bg)] p-2 shadow-md">
          <p className="text-[11px] text-[color:var(--tide-deep)]/70">Remove this tag?</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={pending}
              className="text-xs font-semibold text-[#9b2f22] disabled:opacity-50"
              onClick={() => {
                startTransition(async () => {
                  const fd = new FormData();
                  fd.set("workspaceId", workspaceId);
                  fd.set("taskId", taskId);
                  fd.set("tagId", tagId);
                  await removeTaskTagAction(null, fd);
                  setOpen(false);
                  router.refresh();
                });
              }}
            >
              Remove
            </button>
            <button
              type="button"
              className="text-xs text-[#0A3D45]/60"
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
          </div>
        </span>
      ) : null}
    </span>
  );
}

export function WorkspaceTaskRow({
  workspaceId,
  task,
  userId,
  canEdit,
  canModerateDiscussion = false,
  mustSendApproval = true,
  completeRole = "MEMBER",
  memberCount = 0,
  isRoot,
  publicTagOptions = [],
  privateTagOptions = [],
  urgencyChips,
  assignableMembers = [],
  moveOptions = [],
  showRecurrenceChip = true,
  showTaskHistory = true,
  autoOpen = false,
  listVersion = 0,
}: {
  workspaceId: string;
  task: WorkspaceTaskData;
  userId: string;
  canEdit: boolean;
  canModerateDiscussion?: boolean;
  mustSendApproval?: boolean;
  completeRole?: Role;
  memberCount?: number;
  isRoot: boolean;
  publicTagOptions?: string[];
  privateTagOptions?: string[];
  urgencyChips?: UrgencyChipPrefs;
  assignableMembers?: AssignableMember[];
  moveOptions?: FolderMoveOption[];
  showRecurrenceChip?: boolean;
  showTaskHistory?: boolean;
  autoOpen?: boolean;
  listVersion?: number;
}) {
  const isClaimed = Boolean(task.assigneeId);
  const isOpenAssigned = task.status === "OPEN" && Boolean(task.assigneeId);
  const assignedToOther = isOpenAssigned && task.assigneeId !== userId;
  const canClaim =
    task.canClaimFolder === true &&
    !assignedToOther &&
    (task.status === "OPEN" || (task.status === "CLAIMED" && !task.assigneeId));
  const canCompleteOwn = canCompleteOwnTask({
    role: completeRole,
    mustSendApproval,
    memberCount,
    canReviewFolder: task.canReviewFolder === true,
    assigneeId: task.assigneeId,
    userId,
    status: task.status,
  });
  const canReadyForReview =
    !canCompleteOwn &&
    task.assigneeId === userId &&
    (task.status === "CLAIMED" || task.status === "OPEN");
  const canEditThisTask = task.canEditTask === true;
  const lockedTask = task.status === "IN_REVIEW" || task.status === "DONE";
  const canChecklist =
    canEditThisTask &&
    (!lockedTask ||
      task.createdById === userId ||
      task.canReviewFolder === true ||
      completeRole === "OWNER" ||
      completeRole === "ADMIN");
  const canAddPrivateTag = task.assigneeId === userId;
  const canDeleteThisTask =
    task.canAdminFolder === true || task.createdById === userId;
  const isAdminPlus = completeRole === "OWNER" || completeRole === "ADMIN";
  const canForceUnclaim =
    Boolean(task.assigneeId) &&
    task.status !== "DONE" &&
    (task.assigneeId === userId ||
      task.canReviewFolder === true ||
      isAdminPlus);
  const canReopenDone =
    task.status === "DONE" &&
    (task.canReviewFolder === true || isAdminPlus);
  const showTaskMenu = canEdit || canEditThisTask || canDeleteThisTask;
  const claimLabel =
    isOpenAssigned && task.assigneeId === userId
      ? "Claim assignment"
      : "Claim Task";
  const [expanded, setExpanded] = useState(autoOpen);
  const [checklistError, setChecklistError] = useState<string | null>(null);
  const [checklistPending, startChecklistTransition] = useTransition();
  const checklistLock = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [detail, setDetail] = useState<{
    checklistItems: WorkspaceTaskData["checklistItems"];
    activities: WorkspaceTaskData["activities"];
    comments: TaskCommentView[];
    canDiscuss: boolean;
    hasMoreComments: boolean;
    olderCursor: { createdAt: string; id: string } | null;
  } | null>(
    task.detailsLoaded
      ? {
          checklistItems: task.checklistItems,
          activities: task.activities,
          comments: [],
          canDiscuss: false,
          hasMoreComments: false,
          olderCursor: null,
        }
      : null,
  );
  const [unreadDiscussion, setUnreadDiscussion] = useState(Boolean(task.unreadDiscussion));
  const rowRef = useRef<HTMLLIElement>(null);
  const checklist = detail?.checklistItems ?? task.checklistItems ?? [];
  const activities = detail?.activities ?? task.activities ?? [];
  const isDone = task.status === "DONE";
  const completedLabel = task.completedAt
    ? `Completed ${format(task.completedAt, "MMM d, yyyy")}`
    : "Completed";
  const { blink } = useWorkspaceOnboarding();
  const highlightTaskMenu = showTaskMenu && blink("task-menu");

  const existingPublic = new Set(
    task.tags.filter((tt) => tt.tag.isPublic).map((tt) => tt.tag.name.toLowerCase()),
  );
  const existingPrivate = new Set(
    task.tags.filter((tt) => !tt.tag.isPublic).map((tt) => tt.tag.name.toLowerCase()),
  );
  const availablePublicTags = publicTagOptions.filter(
    (name) => !existingPublic.has(name.toLowerCase()),
  );
  const availablePrivateTags = privateTagOptions.filter(
    (name) => !existingPrivate.has(name.toLowerCase()),
  );

  useEffect(() => {
    setExpanded(autoOpen);
  }, [task.id, isClaimed, autoOpen]);

  useEffect(() => {
    if (!autoOpen) return;
    const node = rowRef.current;
    if (!node) return;
    node.style.scrollMarginTop = "28vh";
    node.scrollIntoView({ behavior: "smooth", block: "start" });
    const url = new URL(window.location.href);
    if (url.searchParams.has("task")) {
      url.searchParams.delete("task");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [autoOpen, task.id]);

  useEffect(() => {
    if (!expanded) return;
    let cancel = false;
    void loadTaskDetailAction(task.id).then((result) => {
      if (cancel || !result.ok) return;
      setDetail({
        checklistItems: result.checklistItems,
        activities: result.activities,
        comments: result.comments,
        canDiscuss: result.canDiscuss,
        hasMoreComments: result.hasMoreComments,
        olderCursor: result.olderCursor,
      });
      if (result.canDiscuss) {
        void markTaskDiscussionReadAction(task.id).then(() => {
          if (!cancel) setUnreadDiscussion(false);
        });
      }
    });
    return () => {
      cancel = true;
    };
  }, [expanded, task.id, listVersion]);

  function reloadChecklist() {
    void loadTaskDetailAction(task.id).then((result) => {
      if (!result.ok) return;
      setDetail({
        checklistItems: result.checklistItems,
        activities: result.activities,
        comments: result.comments,
        canDiscuss: result.canDiscuss,
        hasMoreComments: result.hasMoreComments,
        olderCursor: result.olderCursor,
      });
    });
  }

  function addChecklistItem(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const label = String(new FormData(form).get("label") ?? "").trim();
    if (!label) return;
    if (checklistLock.current) return;
    checklistLock.current = true;
    setChecklistError(null);
    startChecklistTransition(async () => {
      try {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      fd.set("label", label);
      try {
        const result = await addChecklistItemAction(null, fd);
        if (!result || !result.ok) {
          const message = result?.error ?? "Couldn’t add that checklist item.";
          setChecklistError(message);
          showAppToast(message, "error");
          return;
        }
      } catch {
        setChecklistError("Couldn’t add that checklist item.");
        showAppToast("Couldn’t add that checklist item.", "error");
        return;
      }
      form.reset();
      setDetail((current) => ({
        checklistItems: [
          ...(current?.checklistItems ?? task.checklistItems ?? []),
          { id: `pending-${label}`, label, done: false },
        ],
        activities: current?.activities ?? task.activities ?? [],
        comments: current?.comments ?? [],
        canDiscuss: current?.canDiscuss ?? false,
        hasMoreComments: current?.hasMoreComments ?? false,
        olderCursor: current?.olderCursor ?? null,
      }));
      showAppToast("Checklist item added.");
      reloadChecklist();
      } finally {
        checklistLock.current = false;
      }
    });
  }

  function toggleChecklistItem(itemId: string) {
    setChecklistError(null);
    startChecklistTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("taskId", task.id);
      fd.set("itemId", itemId);
      try {
        const result = await toggleChecklistItemAction(null, fd);
        if (!result || !result.ok) {
          setChecklistError(result?.error ?? "Couldn’t save that checkmark.");
          return;
        }
      } catch {
        setChecklistError("Couldn’t save that checkmark.");
        return;
      }
      setDetail((current) => {
        const items = current?.checklistItems ?? task.checklistItems ?? [];
        return {
          checklistItems: items.map((item) =>
            item.id === itemId ? { ...item, done: !item.done } : item,
          ),
          activities: current?.activities ?? task.activities ?? [],
          comments: current?.comments ?? [],
          canDiscuss: current?.canDiscuss ?? false,
          hasMoreComments: current?.hasMoreComments ?? false,
          olderCursor: current?.olderCursor ?? null,
        };
      });
      reloadChecklist();
    });
  }

  function expandFromEmptySpace(e: React.MouseEvent) {
    if (expanded) return;
    const target = e.target as HTMLElement;
    if (target.closest("a, button, input, textarea, select, label, form")) {
      return;
    }
    setExpanded(true);
  }

  function collapseFromHeader(e: React.MouseEvent) {
    e.stopPropagation();
    const target = e.target as HTMLElement;
    if (target.closest("a, button, input, textarea, select, label, form")) {
      return;
    }
    setExpanded(false);
  }

  return (
    <li
      ref={rowRef}
      data-task-id={task.id}
      data-task-name={task.name}
      className={`tide-panel relative overflow-hidden p-4 pl-5 transition ${
        expanded ? "pb-20 sm:pb-4" : "cursor-pointer"
      }`}
      onClick={expandFromEmptySpace}
    >
      <TaskUrgencyEdge priority={task.priority} dueDate={task.dueDate} />

      <div
        className={
          expanded
            ? "flex flex-col items-stretch gap-3"
            : "flex flex-wrap items-start justify-between gap-3"
        }
      >
        <div className={expanded ? "min-w-0 w-full" : "min-w-0 flex-1"}>
          <div
            className={
              expanded
                ? "flex cursor-pointer flex-wrap items-center gap-2 rounded-xl border border-[#0A3D45]/18 bg-[#0A3D45]/[0.03] px-2.5 py-2 transition hover:border-[#0A3D45]/28 hover:bg-[#0A3D45]/[0.05]"
                : "flex flex-wrap items-center gap-2"
            }
            onClick={expanded ? collapseFromHeader : undefined}
            role={expanded ? "button" : undefined}
            tabIndex={expanded ? 0 : undefined}
            aria-label={expanded ? "Collapse task details" : undefined}
            onKeyDown={
              expanded
                ? (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setExpanded(false);
                    }
                  }
                : undefined
            }
          >
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#0A3D45]/70"
              aria-hidden
            >
              <span className="text-sm leading-none">
                {expanded ? "▾" : "▸"}
              </span>
            </span>
            <h3 className="min-w-0 break-words text-lg font-semibold text-[#0A3D45]">
              {task.name}
            </h3>
            {unreadDiscussion ? (
              <span className="rounded-full bg-[#E85D4C] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                New comment
              </span>
            ) : null}
            {isDone ? (
              <span
                className="urgency-chip urgency-chip-neutral rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
                title={
                  task.completedAt
                    ? format(task.completedAt, "MMM d, yyyy · h:mm a")
                    : undefined
                }
              >
                {completedLabel}
              </span>
            ) : (
              <UrgencyChips
                priority={task.priority}
                dueDate={task.dueDate}
                prefs={urgencyChips}
              />
            )}
            {showRecurrenceChip && task.recurrenceCadence ? (
              <span className="rounded-md bg-[#1a7a82]/12 px-2 py-0.5 text-[11px] font-semibold capitalize text-[#0A3D45]/75">
                ↻ {task.recurrenceCadence}
              </span>
            ) : null}
            {!expanded ? (
              <span className="text-xs text-[#0A3D45]/60">
                {isOpenAssigned
                  ? `Assigned to ${
                      task.assignee ? personLabel(task.assignee) : "someone"
                    }`
                  : isClaimed
                    ? `claimed by ${
                        task.assignee ? personLabel(task.assignee) : "someone"
                      }`
                    : "unclaimed"}
              </span>
            ) : (
              <span className="text-xs uppercase tracking-wide text-[#0A3D45]/50">
                {task.status.replace("_", " ")}
              </span>
            )}
            {showTaskMenu ? (
              <span
                className="ml-auto inline-flex"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <TaskEditorMenu
                  workspaceId={workspaceId}
                  task={task}
                  highlightMenu={highlightTaskMenu}
                  moveOptions={moveOptions}
                  canEditTask={canEditThisTask}
                  canDeleteTask={canDeleteThisTask}
                  canManageTask={canEditThisTask}
                  canForceUnclaim={canForceUnclaim}
                />
              </span>
            ) : null}
          </div>

          {expanded ? (
            <>
              {!detail ? (
                <p className="text-sm text-[#0A3D45]/55">Loading details…</p>
              ) : null}
              {isDone ? (
                <div className="mt-2">
                  <UrgencyChips
                    priority={task.priority}
                    dueDate={task.dueDate}
                    prefs={urgencyChips}
                  />
                </div>
              ) : null}
              {isRoot && task.folder ? (
                <p className="mt-2 text-xs text-[#0A3D45]/55">
                  In{" "}
                  <SoftNavLink
                    href={`/app/w/${workspaceId}?folder=${task.folderId}`}
                    pending="dot"
                    compactPending
                    className="relative inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                  >
                    {task.folder.name}
                  </SoftNavLink>
                </p>
              ) : null}
              {task.description ? (
                <p className="mt-1 text-sm text-[#0A3D45]/70">{task.description}</p>
              ) : null}
              <p className="mt-2 text-xs text-[#0A3D45]/55">
                {task.dueDate
                  ? `Due ${formatDateOnly(task.dueDate)}`
                  : "No due date"}
                {isOpenAssigned && task.assignee
                  ? ` · Assigned to ${personLabel(task.assignee)}`
                  : task.assignee
                    ? ` · claimed by ${personLabel(task.assignee)}`
                    : " · unclaimed"}
              </p>
              {!task.assignee && task.lastUnclaimReason ? (
                <div className="mt-2 rounded-md bg-[#0A3D45]/[0.04] px-2.5 py-2 text-xs text-[#0A3D45]/75">
                  <p>
                    <span className="font-semibold">Unclaim reason:</span>{" "}
                    {task.lastUnclaimReason}
                    {task.lastUnclaimedBy
                      ? ` — ${personLabel(task.lastUnclaimedBy)}`
                      : ""}
                  </p>
                  {task.lastUnclaimWorkNote ? (
                    <p className="mt-1">
                      <span className="font-semibold">Work notes:</span>{" "}
                      {task.lastUnclaimWorkNote}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {task.lastSendBackReason ? (
                <div className="mt-2 rounded-md bg-[#9b2f22]/[0.06] px-2.5 py-2 text-xs text-[#0A3D45]/75">
                  <p>
                    <span className="font-semibold">Send-back reason:</span>{" "}
                    {task.lastSendBackReason}
                    {task.lastSentBackBy
                      ? ` — ${personLabel(task.lastSentBackBy)}`
                      : ""}
                  </p>
                </div>
              ) : null}
              {task.completionComment ? (
                <p className="mt-1 text-xs italic text-[#0A3D45]/65">
                  Review note: {task.completionComment}
                </p>
              ) : null}

              {canChecklist || checklist.length > 0 ? (
                <div className="mt-3 rounded-xl border border-[#0A3D45]/10 bg-white/40 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/55">
                    Checklist
                  </p>
                  <ul className="mt-2 space-y-2">
                    {checklist.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center gap-2 text-sm text-[#0A3D45]"
                      >
                        {canChecklist ? (
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <button
                              type="button"
                              disabled={checklistPending}
                              onClick={() => toggleChecklistItem(item.id)}
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-sm ${
                                item.done
                                  ? "border-[#3DBEAB] bg-[#3DBEAB]/25 text-[#0A3D45]"
                                  : "border-[#0A3D45]/25 bg-white/70 text-transparent"
                              }`}
                              aria-label={
                                item.done ? "Mark incomplete" : "Mark complete"
                              }
                            >
                              ✓
                            </button>
                            <span
                              className={
                                item.done
                                  ? "min-w-0 text-[#0A3D45]/45 line-through"
                                  : "min-w-0 text-[#0A3D45]"
                              }
                            >
                              {item.label}
                            </span>
                          </div>
                        ) : (
                          <span
                            className={
                              item.done
                                ? "text-[#0A3D45]/45 line-through"
                                : "text-[#0A3D45]"
                            }
                          >
                            {item.done ? "✓ " : "○ "}
                            {item.label}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {canChecklist ? (
                    <form
                      className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center"
                      onSubmit={addChecklistItem}
                    >
                      <input
                        name="label"
                        required
                        placeholder="Checklist step"
                        className="tide-input text-sm"
                      />
                      <button
                        type="submit"
                        disabled={checklistPending}
                        className="tide-btn-secondary text-sm disabled:opacity-60"
                      >
                        {checklistPending ? "Working…" : "Add item"}
                      </button>
                    </form>
                  ) : null}
                  {checklistError ? (
                    <p className="mt-2 text-xs text-[#9b2f22]">{checklistError}</p>
                  ) : null}
                  <p className="mt-2 text-[11px] text-[#0A3D45]/45">
                    Checkmarks are saved on this task. No admin ping until you
                    send for review.
                  </p>
                </div>
              ) : null}

              {detail?.canDiscuss ? (
                <TaskDiscussion
                  taskId={task.id}
                  userId={userId}
                  canModerate={canModerateDiscussion}
                  comments={detail.comments}
                  hasMoreComments={detail.hasMoreComments}
                  olderCursor={detail.olderCursor}
                  onChanged={reloadChecklist}
                  onCommentsChange={(next) =>
                    setDetail((current) =>
                      current
                        ? {
                            ...current,
                            comments: next.comments,
                            hasMoreComments: next.hasMoreComments,
                            olderCursor: next.olderCursor,
                          }
                        : current,
                    )
                  }
                />
              ) : null}

              {showTaskHistory ? (
              <div className="mt-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setHistoryOpen((v) => !v);
                  }}
                  className="text-xs font-semibold text-[#0A3D45]/65 underline-offset-2 hover:underline"
                >
                  {historyOpen ? "Hide history" : "History"}
                  {activities.length > 0 ? ` (${activities.length})` : ""}
                </button>
                {historyOpen ? (
                  <div className="mt-2 max-h-40 overflow-y-auto rounded-xl border border-[#0A3D45]/10 bg-white/50 p-3">
                    {activities.length === 0 ? (
                      <p className="text-xs text-[#0A3D45]/55">No history yet.</p>
                    ) : (
                      <ul className="space-y-2 text-xs text-[#0A3D45]/75">
                        {activities.map((a) => (
                          <li
                            key={a.id}
                            className="border-b border-[#0A3D45]/6 pb-2 last:border-0 last:pb-0"
                          >
                            <p>{a.message}</p>
                            <p className="mt-0.5 text-[10px] text-[#0A3D45]/45">
                              {format(a.createdAt, "MMM d, yyyy · h:mm a")}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div
          className={
            expanded
              ? "flex w-full min-w-0 flex-col items-stretch gap-2"
              : "flex max-w-full shrink-0 flex-col items-end gap-2"
          }
        >
          {!expanded && canCompleteOwn ? (
            <div
              className="flex flex-wrap items-center justify-end gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <InlineActionForm
                className="flex flex-row items-center gap-2"
                action={completeOwnTaskAction}
                submitLabel="Complete"
                submitVariant="primary"
                onSuccess={() => {
                  window.dispatchEvent(
                    new CustomEvent("rowgon-task-completed", {
                      detail: { taskId: task.id, workspaceId, name: task.name },
                    }),
                  );
                }}
              >
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="taskId" value={task.id} />
              </InlineActionForm>
            </div>
          ) : null}

          {!expanded && canClaim ? (
            <div
              className="flex flex-wrap items-center justify-end gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <InlineActionForm
                className="flex flex-row items-center gap-2"
                action={claimTaskAction}
                submitLabel={claimLabel}
              >
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="taskId" value={task.id} />
              </InlineActionForm>
            </div>
          ) : null}

          {!expanded && assignedToOther ? (
            <p className="rounded-md bg-[#0A3D45]/6 px-2.5 py-1.5 text-[11px] font-semibold text-[#0A3D45]/70">
              Assigned — claim locked
            </p>
          ) : null}

          {expanded ? (
            <div
              className="flex w-full min-w-0 flex-col items-stretch gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              {task.tags.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-1">
                  {task.tags.map((tt) => (
                    <TaskTagChip
                      key={tt.tagId}
                      workspaceId={workspaceId}
                      taskId={task.id}
                      tagId={tt.tagId}
                      name={tt.tag.name}
                      isPublic={tt.tag.isPublic}
                      canRemove={
                        canEdit ||
                        (!tt.tag.isPublic && task.assigneeId === userId)
                      }
                    />
                  ))}
                </div>
              ) : null}

              {canReopenDone ? (
                <InlineActionForm
                  className="flex flex-col gap-2"
                  action={reopenCompletedTaskAction}
                  submitLabel="Reopen"
                >
                  <input type="hidden" name="workspaceId" value={workspaceId} />
                  <input type="hidden" name="taskId" value={task.id} />
                </InlineActionForm>
              ) : null}

              {canCompleteOwn ? (
                <InlineActionForm
                  className="flex flex-col gap-2"
                  action={completeOwnTaskAction}
                  submitLabel="Complete"
                  submitVariant="primary"
                  onSuccess={() => {
                    window.dispatchEvent(
                      new CustomEvent("rowgon-task-completed", {
                        detail: { taskId: task.id, workspaceId, name: task.name },
                      }),
                    );
                  }}
                >
                  <input type="hidden" name="workspaceId" value={workspaceId} />
                  <input type="hidden" name="taskId" value={task.id} />
                </InlineActionForm>
              ) : null}

              {canReadyForReview ? (
                <InlineActionForm
                  className="flex flex-col gap-2"
                  action={completeTaskAction}
                  submitLabel="Ready for review"
                >
                  <input type="hidden" name="workspaceId" value={workspaceId} />
                  <input type="hidden" name="taskId" value={task.id} />
                  <input
                    name="comment"
                    required
                    placeholder="What did you complete?"
                    className="tide-input text-sm"
                  />
                </InlineActionForm>
              ) : null}

              {canAddPrivateTag ? (
                <AddTaskTagsForm
                  workspaceId={workspaceId}
                  taskId={task.id}
                  tags={availablePrivateTags}
                  variant="private"
                />
              ) : null}

              {canEdit ? (
                <AddTaskTagsForm
                  workspaceId={workspaceId}
                  taskId={task.id}
                  tags={availablePublicTags}
                  variant="public"
                />
              ) : null}

              {canEdit &&
              task.status === "OPEN" &&
              assignableMembers.length > 0 ? (
                <InlineActionForm
                  action={assignTaskAction}
                  submitLabel={task.assigneeId ? "Update assign" : "Auto-assign"}
                  className="flex flex-col gap-2"
                >
                  <input type="hidden" name="workspaceId" value={workspaceId} />
                  <input type="hidden" name="taskId" value={task.id} />
                  <select
                    name="assignTo"
                    className="tide-input text-sm"
                    defaultValue={task.assigneeId ?? ""}
                  >
                    <option value="">Manual Assign (anyone)</option>
                    {assignableMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        @{m.username}
                      </option>
                    ))}
                  </select>
                </InlineActionForm>
              ) : null}

              {assignedToOther ? (
                <p className="rounded-md bg-[#0A3D45]/6 px-3 py-2 text-center text-xs font-semibold text-[#0A3D45]/70">
                  Assigned to{" "}
                  {task.assignee ? personLabel(task.assignee) : "someone"} — claim
                  locked
                </p>
              ) : null}

              {task.status === "IN_REVIEW" && task.canReviewFolder ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                  <InlineActionForm
                    className="flex w-full flex-row items-center gap-2 sm:w-auto"
                    action={reviewTaskAction}
                    submitLabel="Approve"
                    onSuccess={() => {
                      window.dispatchEvent(
                        new CustomEvent("rowgon-task-completed", {
                          detail: { taskId: task.id, workspaceId, name: task.name },
                        }),
                      );
                    }}
                  >
                    <input
                      type="hidden"
                      name="workspaceId"
                      value={workspaceId}
                    />
                    <input type="hidden" name="taskId" value={task.id} />
                    <input type="hidden" name="decision" value="approve" />
                  </InlineActionForm>
                  <SendBackTaskControl
                    workspaceId={workspaceId}
                    taskId={task.id}
                  />
                </div>
              ) : null}

              {canClaim ? (
                <InlineActionForm
                  className="flex w-full flex-col gap-2"
                  action={claimTaskAction}
                  submitLabel={claimLabel}
                  submitClassName="w-full"
                >
                  <input
                    type="hidden"
                    name="workspaceId"
                    value={workspaceId}
                  />
                  <input type="hidden" name="taskId" value={task.id} />
                </InlineActionForm>
              ) : null}

              {task.assigneeId === userId &&
              (task.status === "CLAIMED" || task.status === "OPEN") ? (
                <div className="w-full">
                  <UnclaimTaskControl
                    workspaceId={workspaceId}
                    taskId={task.id}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}
