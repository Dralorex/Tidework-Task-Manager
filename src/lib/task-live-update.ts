export const TASK_UPDATED_EVENT = "rowgon-task-updated";

export type TaskLivePatch = {
  workspaceId: string;
  taskId: string;
  name?: string;
  status?: "OPEN" | "CLAIMED" | "IN_REVIEW" | "DONE";
  lastSendBackReason?: string | null;
};

export function publishTaskLiveUpdate(patch: TaskLivePatch) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TASK_UPDATED_EVENT, { detail: patch }));
}
