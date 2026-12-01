"use client";

import Link from "next/link";
import {
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { blinkRing } from "@/app/components/onboarding-prompt";
import { useWorkspaceOnboarding } from "@/app/components/workspace-onboarding-context";
import {
  isFolderCreateStep,
  isRoleCreateStep,
} from "@/lib/workspace-onboarding";

type EditButton = {
  id: string;
  label: string;
  href?: string;
};

type EditContextValue = {
  editOpen: boolean;
  toggleEdit: () => void;
  buttons: EditButton[];
  panels: Record<string, ReactNode>;
  panelId: string | null;
  setPanelId: (id: string | null) => void;
  capBillingHref: string | null;
};

const EditContext = createContext<EditContextValue | null>(null);

export function EditWorkspaceButton() {
  const ctx = useContext(EditContext);
  const { active, step } = useWorkspaceOnboarding();
  if (!ctx) return null;

  const tourPanel = !active
    ? null
    : isRoleCreateStep(step)
      ? "roles"
      : isFolderCreateStep(step)
        ? "folders"
        : null;

  return (
    <button
      type="button"
      aria-expanded={ctx.editOpen}
      onClick={() => {
        const opening = !ctx.editOpen;
        ctx.toggleEdit();
        if (opening && tourPanel) ctx.setPanelId(tourPanel);
      }}
      className={`${
        ctx.editOpen
          ? "tide-btn-primary min-h-9 px-3 py-1.5 text-sm"
          : "tide-btn-secondary min-h-9 px-3 py-1.5 text-sm"
      } ${blinkRing(Boolean(tourPanel) && !ctx.editOpen)}`}
    >
      Edit Workspace
    </button>
  );
}

export function WorkspaceEditProvider({
  buttons,
  panels,
  capBillingHref,
  startOpen = false,
  children,
}: {
  buttons: EditButton[];
  panels: Record<string, ReactNode>;
  capBillingHref?: string | null;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [editOpen, setEditOpen] = useState(startOpen);
  const [panelId, setPanelId] = useState<string | null>(
    startOpen ? (buttons.find((button) => !button.href)?.id ?? null) : null,
  );

  return (
    <EditContext.Provider
      value={{
        editOpen,
        toggleEdit: () => setEditOpen((open) => !open),
        buttons,
        panels,
        panelId,
        setPanelId: (id) => setPanelId(id),
        capBillingHref: capBillingHref ?? null,
      }}
    >
      {children}
    </EditContext.Provider>
  );
}

export function WorkspaceEditPanels() {
  const ctx = useContext(EditContext);
  if (!ctx) return null;
  const panel = ctx.panelId ? ctx.panels[ctx.panelId] : null;

  if (!ctx.editOpen) {
    if (!ctx.capBillingHref) return null;
    return (
      <div className="mt-3">
        <Link
          href={ctx.capBillingHref}
          className="tide-btn-primary inline-flex min-h-9 px-3 py-1.5 text-sm"
        >
          Billing
        </Link>
      </div>
    );
  }

  if (ctx.buttons.length === 0) return null;

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap gap-2">
        {ctx.buttons.map((button) =>
          button.href ? (
            <Link
              key={button.id}
              href={button.href}
              className="tide-btn-secondary min-h-9 px-3 py-1.5 text-sm"
            >
              {button.label}
            </Link>
          ) : (
            <button
              key={button.id}
              type="button"
              aria-pressed={ctx.panelId === button.id}
              onClick={() =>
                ctx.setPanelId(ctx.panelId === button.id ? null : button.id)
              }
              className={
                ctx.panelId === button.id
                  ? "tide-btn-primary min-h-9 px-3 py-1.5 text-sm"
                  : "tide-btn-secondary min-h-9 px-3 py-1.5 text-sm"
              }
            >
              {button.label}
            </button>
          ),
        )}
      </div>
      {panel ? <div className="tide-panel p-4">{panel}</div> : null}
    </div>
  );
}
