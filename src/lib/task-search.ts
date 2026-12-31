import { searchRelevance } from "@/lib/utils";

type SearchPerson = {
  username: string;
  nickname?: string | null;
} | null;

export type SearchableTask = {
  name: string;
  description: string;
  completionComment?: string | null;
  lastSendBackReason?: string | null;
  lastUnclaimWorkNote?: string | null;
  folder?: { name: string } | null;
  tags: { tag: { name: string } }[];
  assignee?: SearchPerson;
  createdBy?: SearchPerson;
  checklistItems?: { label: string }[];
  comments?: { body: string }[];
};

function personText(person: SearchPerson) {
  if (!person) return "";
  return [person.nickname, person.username].filter(Boolean).join(" ");
}

/** Best match across the task name, notes, checklist, tags, folder, and people. Name matches rank highest. */
export function searchTaskRelevance(query: string, task: SearchableTask) {
  const fields: { text: string; weight: number }[] = [
    { text: task.name, weight: 1 },
    { text: task.description, weight: 0.72 },
    { text: task.completionComment ?? "", weight: 0.7 },
    { text: task.lastSendBackReason ?? "", weight: 0.66 },
    { text: task.lastUnclaimWorkNote ?? "", weight: 0.66 },
    { text: task.folder?.name ?? "", weight: 0.64 },
    ...task.tags.map((link) => ({ text: link.tag.name, weight: 0.68 })),
    ...(task.checklistItems ?? []).map((item) => ({
      text: item.label,
      weight: 0.7,
    })),
    ...(task.comments ?? []).map((comment) => ({
      text: comment.body,
      weight: 0.62,
    })),
    { text: personText(task.assignee ?? null), weight: 0.6 },
    { text: personText(task.createdBy ?? null), weight: 0.56 },
  ];

  let best = 0;
  for (const field of fields) {
    if (!field.text) continue;
    best = Math.max(best, searchRelevance(query, field.text) * field.weight);
  }
  return best;
}
