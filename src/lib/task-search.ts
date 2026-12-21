import { searchRelevance } from "@/lib/utils";

type SearchPerson = {
  username: string;
  nickname?: string | null;
} | null;

export type SearchableTask = {
  name: string;
  description: string;
  folder?: { name: string } | null;
  tags: { tag: { name: string } }[];
  assignee?: SearchPerson;
  createdBy?: SearchPerson;
};

function personText(person: SearchPerson) {
  if (!person) return "";
  return [person.nickname, person.username].filter(Boolean).join(" ");
}

/** Best match across the task name, description, tags, folder, and people. Name matches rank highest. */
export function searchTaskRelevance(query: string, task: SearchableTask) {
  const fields: { text: string; weight: number }[] = [
    { text: task.name, weight: 1 },
    { text: task.description, weight: 0.72 },
    { text: task.folder?.name ?? "", weight: 0.64 },
    ...task.tags.map((link) => ({ text: link.tag.name, weight: 0.68 })),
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
