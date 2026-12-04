"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { saveWorkspaceSortAction } from "@/app/actions/workspace-sort";
import { AppLink } from "@/app/components/app-link";
import { WorkspaceCardMenu } from "@/app/components/workspace-card-menu";
import {
  builtinLabel,
  isManualLike,
  sortLabel,
  sortWorkspaces,
  type BuiltinSortId,
  type WorkspaceSortState,
} from "@/lib/workspace-sort";

export type WorkspaceCardData = {
  membershipId: string;
  workspaceId: string;
  name: string;
  role: string;
  lastVisitedAt: string | null;
  lastActivityAt: string | null;
};

const HOLD_MS = 180;

function GripIcon({ small = false }: { small?: boolean }) {
  const dot = small ? 2 : 2.5;
  return (
    <svg
      width={small ? 10 : 14}
      height={small ? 14 : 18}
      viewBox="0 0 14 18"
      aria-hidden
      className="text-[color:var(--tide-deep)]/45"
    >
      {[0, 1, 2].flatMap((row) =>
        [0, 1].map((col) => (
          <circle
            key={`${row}-${col}`}
            cx={3 + col * 8}
            cy={3 + row * 6}
            r={dot}
            fill="currentColor"
          />
        )),
      )}
    </svg>
  );
}

function moveItem<T>(items: T[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) {
    return items;
  }
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function nearestIndex(container: HTMLElement, x: number, y: number, attr: string) {
  const nodes = [...container.querySelectorAll<HTMLElement>(`[${attr}]`)];
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  nodes.forEach((node, index) => {
    const rect = node.getBoundingClientRect();
    const dx = rect.left + rect.width / 2 - x;
    const dy = rect.top + rect.height / 2 - y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

export function WorkspaceBoard({
  cards,
  initialSort,
}: {
  cards: WorkspaceCardData[];
  initialSort: WorkspaceSortState;
}) {
  const [sort, setSort] = useState(initialSort);
  const [menuOpen, setMenuOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [settledId, setSettledId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sortRef = useRef(sort);
  const cardsRef = useRef(cards);
  sortRef.current = sort;
  cardsRef.current = cards;

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (dragRef.current?.active) return;
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
        setCustomOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen]);
  const dragRef = useRef<{
    kind: "card" | "menu" | "custom";
    id: string;
    pointer: number;
    timer: number;
    active: boolean;
  } | null>(null);

  function commit(next: WorkspaceSortState, persist = true) {
    sortRef.current = next;
    setSort(next);
    if (!persist) return;
    startTransition(() => {
      void saveWorkspaceSortAction(next);
    });
  }

  function orderedIds(state: WorkspaceSortState) {
    return sortWorkspaces(cardsRef.current, state).map((card) => card.workspaceId);
  }

  function visibleMenuRows(state: WorkspaceSortState = sortRef.current) {
    const customIds = new Set(state.customs.map((row) => row.id));
    if (state.customs.length < 2) {
      return state.menuOrder.map((id) => ({
        id,
        kind: customIds.has(id) ? ("custom" as const) : ("builtin" as const),
      }));
    }
    let placed = false;
    const rows: { id: string; kind: "builtin" | "custom" | "group" }[] = [];
    for (const id of state.menuOrder) {
      if (customIds.has(id)) {
        if (!placed) {
          rows.push({ id: "custom-group", kind: "group" });
          placed = true;
        }
      } else {
        rows.push({ id, kind: "builtin" });
      }
    }
    if (!placed) rows.push({ id: "custom-group", kind: "group" });
    return rows;
  }

  function applyMenuRows(
    rows: { id: string; kind: "builtin" | "custom" | "group" }[],
    persist = false,
  ) {
    const state = sortRef.current;
    const customIds = state.customs.map((row) => row.id);
    const menuOrder = rows.flatMap((row) =>
      row.kind === "group" ? customIds : [row.id],
    );
    commit({ ...state, menuOrder }, persist);
  }

  function beginHold(
    kind: "card" | "menu" | "custom",
    id: string,
    event: React.PointerEvent,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const pointer = event.pointerId;
    const timer = window.setTimeout(() => {
      if (!dragRef.current || dragRef.current.pointer !== pointer) return;
      dragRef.current.active = true;
      setDraggingId(id);
    }, HOLD_MS);
    dragRef.current = { kind, id, pointer, timer, active: false };

    function move(ev: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || !drag.active || ev.pointerId !== drag.pointer) return;
      const container =
        drag.kind === "card"
          ? listRef.current
          : drag.kind === "custom"
            ? menuRef.current?.querySelector<HTMLElement>("[data-custom-list]")
            : menuRef.current?.querySelector<HTMLElement>("[data-menu-list]");
      if (!container) return;
      const index = nearestIndex(container, ev.clientX, ev.clientY, "data-reorder-id");
      const state = sortRef.current;
      if (drag.kind === "card") {
        const current = orderedIds(state);
        const from = current.indexOf(drag.id);
        if (from < 0 || from === index) return;
        const order = moveItem(current, from, index);
        if (state.activeId === "manual") commit({ ...state, manualOrder: order }, false);
        else {
          commit({
            ...state,
            customs: state.customs.map((row) =>
              row.id === state.activeId ? { ...row, order } : row,
            ),
          }, false);
        }
        return;
      }
      if (drag.kind === "custom") {
        const ids = state.customs.map((row) => row.id);
        const from = ids.indexOf(drag.id);
        if (from < 0 || from === index) return;
        const nextIds = moveItem(ids, from, index);
        const byId = new Map(state.customs.map((row) => [row.id, row]));
        const customs = nextIds.map((customId) => byId.get(customId)!);
        const idSet = new Set(ids);
        let inserted = false;
        const menuOrder: string[] = [];
        for (const menuId of state.menuOrder) {
          if (idSet.has(menuId)) {
            if (!inserted) {
              menuOrder.push(...nextIds);
              inserted = true;
            }
          } else menuOrder.push(menuId);
        }
        commit({ ...state, customs, menuOrder }, false);
        return;
      }
      const rows = visibleMenuRows(state);
      const from = rows.findIndex((row) => row.id === drag.id);
      if (from >= 0 && from !== index) applyMenuRows(moveItem(rows, from, index), false);
    }

    function end(ev: PointerEvent) {
      const drag = dragRef.current;
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (drag?.active) {
        setSettledId(drag.id);
        window.setTimeout(() => setSettledId(null), 240);
        void saveWorkspaceSortAction(sortRef.current);
      }
      dragRef.current = null;
      setDraggingId(null);
      if (drag?.kind === "custom" && drag.active) {
        const flyout = menuRef.current?.querySelector("[data-custom-list]");
        const target = document.elementFromPoint(ev.clientX, ev.clientY);
        if (flyout && target && !flyout.contains(target) && !menuRef.current?.contains(target)) {
          setCustomOpen(false);
        }
      }
    }

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  function addCustom() {
    const id = `c_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const name = `Custom ${sort.customs.length + 1}`;
    const order = sortWorkspaces(cards, sort).map((card) => card.workspaceId);
    const menuOrder = [...sort.menuOrder];
    const manualAt = menuOrder.indexOf("manual");
    menuOrder.splice(manualAt >= 0 ? manualAt + 1 : menuOrder.length, 0, id);
    commit({
      ...sort,
      activeId: id,
      customs: [...sort.customs, { id, name, order }],
      menuOrder,
    });
    setRenameId(id);
    setCustomOpen(sort.customs.length + 1 >= 2);
  }

  function selectSort(id: string) {
    if (draggingId) return;
    commit({ ...sort, activeId: id });
    setMenuOpen(false);
    setCustomOpen(false);
  }

  function rowLabel(id: string, kind: "builtin" | "custom" | "group") {
    if (kind === "group") return "Custom";
    if (kind === "custom") return sort.customs.find((row) => row.id === id)?.name || "Custom";
    return builtinLabel(id as BuiltinSortId, sort);
  }

  const shown = sortWorkspaces(cards, sort);
  const manualActive = isManualLike(sort);
  const rows = visibleMenuRows();
  const finePointer =
    typeof window !== "undefined" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  return (
    <div className="sm:col-span-2 lg:col-span-3">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[#0A3D45]/70">Sorted by {sortLabel(sort)}</p>
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            className="tide-btn-secondary text-sm"
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen((open) => !open);
              setCustomOpen(false);
            }}
          >
            Organize
          </button>
          {menuOpen ? (
            <div className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-[color:var(--panel-border)] bg-[color:var(--menu-bg)] p-2 text-[color:var(--tide-ink)] shadow-xl">
              <div data-menu-list className="space-y-1">
                {rows.map((row) => (
                  <div key={row.id}>
                    <div
                      data-reorder-id={row.id}
                      className={`flex items-center gap-1 rounded-lg ${
                        draggingId === row.id ? "bg-[#0A3D45]/10" : ""
                      } ${settledId === row.id ? "rowgon-settle" : ""}`}
                      onMouseEnter={() => {
                        if (row.kind === "group" && finePointer) setCustomOpen(true);
                      }}
                    >
                      <button
                        type="button"
                        aria-label={`Reorder ${rowLabel(row.id, row.kind)}`}
                        className="cursor-grab touch-none px-1 py-2 active:cursor-grabbing"
                        onPointerDown={(event) => beginHold("menu", row.id, event)}
                      >
                        <GripIcon small />
                      </button>
                      {renameId === row.id && row.kind !== "group" ? (
                        <input
                          autoFocus
                          defaultValue={rowLabel(row.id, row.kind)}
                          className="tide-input my-1 h-8 flex-1 text-sm"
                          onBlur={(event) => {
                            const name = event.target.value.trim().slice(0, 40);
                            setRenameId(null);
                            if (!name) return;
                            if (row.id === "manual") commit({ ...sort, manualName: name });
                            else if (row.kind === "custom") {
                              commit({
                                ...sort,
                                customs: sort.customs.map((custom) =>
                                  custom.id === row.id ? { ...custom, name } : custom,
                                ),
                              });
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") event.currentTarget.blur();
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className={`min-w-0 flex-1 truncate px-1 py-2 text-left text-sm ${
                            sort.activeId === row.id ||
                            (row.kind === "group" && sort.activeId.startsWith("c_"))
                              ? "font-semibold text-[#0A3D45]"
                              : "text-[#0A3D45]/80"
                          }`}
                          onClick={() => {
                            if (row.kind === "group") {
                              if (!finePointer) setCustomOpen((open) => !open);
                              return;
                            }
                            selectSort(row.id);
                          }}
                        >
                          {rowLabel(row.id, row.kind)}
                          {row.id === "name"
                            ? sort.nameDirection === "desc"
                              ? " · Z–A"
                              : " · A–Z"
                            : ""}
                        </button>
                      )}
                      {row.id === "name" ? (
                        <button
                          type="button"
                          className="px-2 text-xs font-semibold text-[#0A3D45]/70"
                          onClick={() =>
                            commit({
                              ...sort,
                              activeId: "name",
                              nameDirection: sort.nameDirection === "asc" ? "desc" : "asc",
                            })
                          }
                        >
                          {sort.nameDirection === "desc" ? "Z–A" : "A–Z"}
                        </button>
                      ) : null}
                      {row.id === "manual" || row.kind === "custom" ? (
                        <button
                          type="button"
                          className="px-1 text-xs text-[#0A3D45]/50"
                          onClick={() => setRenameId(row.id)}
                        >
                          Rename
                        </button>
                      ) : null}
                      {row.kind === "custom" ? (
                        <button
                          type="button"
                          className="px-1 text-xs text-[#9b2f22]"
                          onClick={() => {
                            const customs = sort.customs.filter((custom) => custom.id !== row.id);
                            commit({
                              ...sort,
                              activeId: sort.activeId === row.id ? "ownership" : sort.activeId,
                              customs,
                              menuOrder: sort.menuOrder.filter((id) => id !== row.id),
                            });
                          }}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                    {row.id === "manual" ? (
                      <button
                        type="button"
                        title="Add Custom Profile"
                        className="ml-7 mt-1 flex h-7 w-7 items-center justify-center rounded-full bg-[#0A3D45]/8 text-sm font-bold text-[#0A3D45]"
                        onClick={addCustom}
                      >
                        +
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              {customOpen && sort.customs.length >= 2 ? (
                <div
                  data-custom-list
                  className="mt-2 space-y-1 rounded-lg border border-[#0A3D45]/10 p-2"
                >
                  <div className="flex items-center justify-between px-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#0A3D45]/45">
                      Custom
                    </p>
                    <button
                      type="button"
                      className="text-xs text-[#0A3D45]/60"
                      onClick={() => setCustomOpen(false)}
                    >
                      X
                    </button>
                  </div>
                  {sort.customs.map((custom) => (
                    <div
                      key={custom.id}
                      data-reorder-id={custom.id}
                      className={`flex items-center gap-1 rounded-lg ${
                        draggingId === custom.id ? "bg-[#0A3D45]/10" : ""
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`Reorder ${custom.name}`}
                        className="cursor-grab touch-none px-1 py-2"
                        onPointerDown={(event) => beginHold("custom", custom.id, event)}
                      >
                        <GripIcon small />
                      </button>
                      {renameId === custom.id ? (
                        <input
                          autoFocus
                          defaultValue={custom.name}
                          className="tide-input my-1 h-8 min-w-0 flex-1 text-sm"
                          onBlur={(event) => {
                            const name = event.target.value.trim().slice(0, 40);
                            setRenameId(null);
                            if (!name) return;
                            commit({
                              ...sort,
                              customs: sort.customs.map((row) =>
                                row.id === custom.id ? { ...row, name } : row,
                              ),
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") event.currentTarget.blur();
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate px-1 py-2 text-left text-sm"
                          onClick={() => selectSort(custom.id)}
                        >
                          {custom.name}
                        </button>
                      )}
                      <button
                        type="button"
                        className="px-1 text-xs text-[#0A3D45]/50"
                        onClick={() => setRenameId(custom.id)}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="px-1 text-xs text-[#9b2f22]"
                        onClick={() => {
                          const customs = sort.customs.filter((row) => row.id !== custom.id);
                          commit({
                            ...sort,
                            activeId: sort.activeId === custom.id ? "ownership" : sort.activeId,
                            customs,
                            menuOrder: sort.menuOrder.filter((id) => id !== custom.id),
                          });
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="mt-2 w-full px-2 py-1 text-left text-xs text-[#0A3D45]/55"
                onClick={() =>
                  commit({
                    ...sort,
                    menuOrder: [
                      "ownership",
                      "name",
                      "lastWorked",
                      "latestChanges",
                      "manual",
                      ...sort.customs.map((custom) => custom.id),
                    ],
                  })
                }
              >
                Reset sort menu order
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div ref={listRef} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((card) => (
          <div
            key={card.membershipId}
            data-reorder-id={card.workspaceId}
            className={`tide-panel relative flex gap-2 p-5 transition hover:-translate-y-0.5 hover:shadow-lg ${
              draggingId === card.workspaceId ? "bg-[#0A3D45]/10" : ""
            } ${settledId === card.workspaceId ? "rowgon-settle" : ""}`}
          >
            {manualActive ? (
              <button
                type="button"
                aria-label={`Reorder ${card.name}`}
                className="cursor-grab touch-none self-stretch pr-1 active:cursor-grabbing"
                onPointerDown={(event) => beginHold("card", card.workspaceId, event)}
              >
                <GripIcon />
              </button>
            ) : null}
            <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
              <AppLink
                href={`/app/w/${card.workspaceId}`}
                pending="sheen"
                className="relative min-w-0 flex-1 rounded-lg"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
                    {card.name}
                  </p>
                  {card.role === "OWNER" ? (
                    <span className="rounded-md bg-[#0A3D45]/10 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#0A3D45]">
                      Owner
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-sm capitalize text-[#0A3D45]/60">
                  {card.role.toLowerCase()}
                </p>
              </AppLink>
              <WorkspaceCardMenu
                workspaceId={card.workspaceId}
                workspaceName={card.name}
                role={card.role}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
