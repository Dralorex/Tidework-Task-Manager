/** Hidden-folder task detail is indistinguishable from a missing task. */
export function hiddenFolderTaskDetail() {
  return { ok: false as const, error: "Task not found." };
}

export function hiddenFolderDetailPayload(accessOk: boolean) {
  if (!taskDetailAllowed(accessOk)) return hiddenFolderTaskDetail();
  return null;
}

export function taskDetailAllowed(accessOk: boolean) {
  return accessOk;
}
