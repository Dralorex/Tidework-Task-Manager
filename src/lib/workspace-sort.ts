export const BUILTIN_SORT_IDS = [
  "ownership",
  "name",
  "lastWorked",
  "latestChanges",
  "manual",
] as const;

export type BuiltinSortId = (typeof BUILTIN_SORT_IDS)[number];

export type CustomSortProfile = {
  id: string;
  name: string;
  order: string[];
};

export type WorkspaceSortState = {
  activeId: string;
  nameDirection: "asc" | "desc";
  menuOrder: string[];
  manualName: string;
  manualOrder: string[];
  customs: CustomSortProfile[];
};

export const DEFAULT_WORKSPACE_SORT: WorkspaceSortState = {
  activeId: "ownership",
  nameDirection: "asc",
  menuOrder: [...BUILTIN_SORT_IDS],
  manualName: "Manual",
  manualOrder: [],
  customs: [],
};

const ROLE_RANK: Record<string, number> = {
  OWNER: 0,
  ADMIN: 1,
  EDITOR: 2,
  MEMBER: 3,
};

export type SortableWorkspace = {
  workspaceId: string;
  name: string;
  role: string;
  lastVisitedAt: string | null;
  lastActivityAt: string | null;
};

function isBuiltin(id: string): id is BuiltinSortId {
  return (BUILTIN_SORT_IDS as readonly string[]).includes(id);
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function parseWorkspaceSort(raw: string | null | undefined): WorkspaceSortState {
  const base: WorkspaceSortState = {
    ...DEFAULT_WORKSPACE_SORT,
    menuOrder: [...DEFAULT_WORKSPACE_SORT.menuOrder],
    manualOrder: [],
    customs: [],
  };
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceSortState>;
    const customs = Array.isArray(parsed.customs)
      ? parsed.customs
          .filter(
            (row): row is CustomSortProfile =>
              !!row &&
              typeof row.id === "string" &&
              row.id.startsWith("c_") &&
              typeof row.name === "string",
          )
          .slice(0, 30)
          .map((row) => ({
            id: row.id,
            name: row.name.trim().slice(0, 40) || "Custom",
            order: cleanIds(row.order),
          }))
      : [];
    const customIds = new Set(customs.map((row) => row.id));
    const known = new Set<string>([...BUILTIN_SORT_IDS, ...customIds]);
    const menuOrder = cleanIds(parsed.menuOrder).filter((id) => known.has(id));
    for (const id of BUILTIN_SORT_IDS) {
      if (!menuOrder.includes(id)) menuOrder.push(id);
    }
    for (const id of customIds) {
      if (!menuOrder.includes(id)) menuOrder.push(id);
    }
    const activeId =
      typeof parsed.activeId === "string" && known.has(parsed.activeId)
        ? parsed.activeId
        : "ownership";
    return {
      activeId,
      nameDirection: parsed.nameDirection === "desc" ? "desc" : "asc",
      menuOrder,
      manualName:
        typeof parsed.manualName === "string" && parsed.manualName.trim()
          ? parsed.manualName.trim().slice(0, 40)
          : "Manual",
      manualOrder: cleanIds(parsed.manualOrder),
      customs,
    };
  } catch {
    return base;
  }
}

export function sortLabel(state: WorkspaceSortState): string {
  if (state.activeId === "name") {
    return state.nameDirection === "desc" ? "Name (Z–A)" : "Name (A–Z)";
  }
  if (state.activeId === "ownership") return "Ownership";
  if (state.activeId === "lastWorked") return "Last Worked On";
  if (state.activeId === "latestChanges") return "Latest Changes";
  if (state.activeId === "manual") return state.manualName || "Manual";
  const custom = state.customs.find((row) => row.id === state.activeId);
  return custom?.name || "Custom";
}

export function isManualLike(state: WorkspaceSortState) {
  return state.activeId === "manual" || state.activeId.startsWith("c_");
}

function byName(a: SortableWorkspace, b: SortableWorkspace, direction: "asc" | "desc") {
  const cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return direction === "desc" ? -cmp : cmp;
}

function applyOrder<T extends SortableWorkspace>(items: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...items].sort((a, b) => {
    const ar = rank.has(a.workspaceId) ? rank.get(a.workspaceId)! : Number.MAX_SAFE_INTEGER;
    const br = rank.has(b.workspaceId) ? rank.get(b.workspaceId)! : Number.MAX_SAFE_INTEGER;
    if (ar !== br) return ar - br;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

export function sortWorkspaces<T extends SortableWorkspace>(
  items: T[],
  state: WorkspaceSortState,
): T[] {
  if (state.activeId === "name") {
    return [...items].sort((a, b) => byName(a, b, state.nameDirection));
  }
  if (state.activeId === "ownership") {
    return [...items].sort((a, b) => {
      const ar = ROLE_RANK[a.role] ?? 9;
      const br = ROLE_RANK[b.role] ?? 9;
      if (ar !== br) return ar - br;
      return byName(a, b, "asc");
    });
  }
  if (state.activeId === "lastWorked") {
    return [...items].sort((a, b) => {
      const at = a.lastVisitedAt ? Date.parse(a.lastVisitedAt) : 0;
      const bt = b.lastVisitedAt ? Date.parse(b.lastVisitedAt) : 0;
      if (at !== bt) return bt - at;
      return byName(a, b, "asc");
    });
  }
  if (state.activeId === "latestChanges") {
    return [...items].sort((a, b) => {
      const at = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
      const bt = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
      if (at !== bt) return bt - at;
      return byName(a, b, "asc");
    });
  }
  if (state.activeId === "manual") return applyOrder(items, state.manualOrder);
  const custom = state.customs.find((row) => row.id === state.activeId);
  if (custom) return applyOrder(items, custom.order);
  return [...items].sort((a, b) => byName(a, b, "asc"));
}

export function builtinLabel(id: BuiltinSortId, state: WorkspaceSortState) {
  if (id === "manual") return state.manualName || "Manual";
  if (id === "ownership") return "Ownership";
  if (id === "name") return "Name";
  if (id === "lastWorked") return "Last Worked On";
  return "Latest Changes";
}

export function isBuiltinSortId(id: string): id is BuiltinSortId {
  return isBuiltin(id);
}
