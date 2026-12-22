/** Hidden-folder task detail is indistinguishable from a missing task. */
export function hiddenFolderTaskDetail() {
  return { ok: false as const, error: "Task not found." };
}

export function taskDetailAllowed(accessOk: boolean) {
  return accessOk;
}
