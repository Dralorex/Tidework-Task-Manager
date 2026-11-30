"use client";

import { useState, useTransition } from "react";
import {
  createAdminCodeAction,
  deactivateAdminCodeAction,
} from "@/app/actions/admin-codes";

export type AdminCodeRow = {
  id: string;
  code: string;
  kind: string;
  discountPercent: number;
  durationMonths: number;
  maxRedemptions: number;
  maxPerUser: number;
  redemptionCount: number;
  accounts: { key: string; account: string; count: number; workspaces: string[] }[];
  active: boolean;
  expiresAt: string | null;
  note: string | null;
};

export function AdminCodesPanel({ codes }: { codes: AdminCodeRow[] }) {
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function create(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await createAdminCodeAction(null, formData);
      if (!result.ok) setError(result.error);
      else setNote(result.message);
    });
  }

  function turnOff(id: string) {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("id", id);
      const result = await deactivateAdminCodeAction(null, fd);
      if (!result.ok) setError(result.error);
      else setNote(result.message);
    });
  }

  return (
    <div className="space-y-8">
      <form action={create} className="tide-panel space-y-4 p-5">
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
          New code
        </h2>
        <label className="block text-sm text-[#0A3D45]">
          Code
          <input
            name="code"
            placeholder="Leave blank to generate one"
            autoCapitalize="characters"
            spellCheck={false}
            className="tide-input mt-1 w-full font-mono uppercase"
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm text-[#0A3D45]">
            Discount %
            <input
              name="discountPercent"
              type="number"
              min={1}
              max={100}
              defaultValue={100}
              required
              className="tide-input mt-1 w-full"
            />
          </label>
          <label className="block text-sm text-[#0A3D45]">
            Max uses
            <input
              name="maxUses"
              type="number"
              min={1}
              defaultValue={1}
              required
              className="tide-input mt-1 w-full"
            />
            <span className="mt-1 block text-xs text-[#0A3D45]/60">
              Workspaces that can redeem it, in total.
            </span>
          </label>
          <label className="block text-sm text-[#0A3D45]">
            Uses per person
            <input
              name="maxPerUser"
              type="number"
              min={1}
              defaultValue={1}
              required
              className="tide-input mt-1 w-full"
            />
            <span className="mt-1 block text-xs text-[#0A3D45]/60">
              How many times one account can redeem it.
            </span>
          </label>
          <label className="block text-sm text-[#0A3D45]">
            Months on the bill
            <input
              name="durationMonths"
              type="number"
              min={1}
              max={36}
              defaultValue={3}
              required
              className="tide-input mt-1 w-full"
            />
          </label>
        </div>
        <label className="block text-sm text-[#0A3D45]">
          Last day it can be redeemed
          <input name="expiresOn" type="date" className="tide-input mt-1 w-full" />
          <span className="mt-1 block text-xs text-[#0A3D45]/60">
            Leave this empty and the code stays up until you turn it off.
          </span>
        </label>
        <label className="block text-sm text-[#0A3D45]">
          Note
          <input name="note" className="tide-input mt-1 w-full" placeholder="Optional" />
        </label>
        <button type="submit" className="tide-btn-primary text-sm" disabled={pending}>
          Create code
        </button>
      </form>

      {error ? (
        <p className="text-sm text-[#E85D4C]" role="alert">
          {error}
        </p>
      ) : null}
      {note ? <p className="text-sm text-[#0A3D45]">{note}</p> : null}

      <div className="space-y-3">
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
          Codes
        </h2>
        {codes.length === 0 ? (
          <p className="text-sm text-[#0A3D45]/60">No codes yet.</p>
        ) : (
          <ul className="space-y-3">
            {codes.map((code) => {
              const open = code.active && (!code.expiresAt || new Date(code.expiresAt) > new Date());
              return (
                <li key={code.id} className="tide-panel p-4 text-sm text-[#0A3D45]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-base font-semibold">{code.code}</p>
                      <p className="mt-1 text-[#0A3D45]/75">
                        {code.kind === "all_plans"
                          ? "Older free-enterprise pass"
                          : `${code.discountPercent}% off for ${code.durationMonths} ${code.durationMonths === 1 ? "month" : "months"}`}
                        {" · "}
                        {code.redemptionCount} / {code.maxRedemptions} uses
                        {" · "}
                        {code.maxPerUser} per person
                      </p>
                      {code.accounts.length === 0 ? (
                        <p className="text-[#0A3D45]/60">No account has used this yet.</p>
                      ) : (
                        <ul className="mt-2 space-y-1 text-[#0A3D45]/75">
                          {code.accounts.map((account) => (
                            <li key={account.key}>
                              {account.account} has used it {account.count}{" "}
                              {account.count === 1 ? "time" : "times"}
                              {account.workspaces.length > 0
                                ? ` · ${account.workspaces.join(", ")}`
                                : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="text-[#0A3D45]/60">
                        {code.expiresAt
                          ? `Redeem through ${new Date(code.expiresAt).toLocaleDateString("en-US", { timeZone: "America/Denver" })}`
                          : "Stays up until turned off"}
                        {open ? "" : " · Closed"}
                      </p>
                      {code.note ? (
                        <p className="mt-1 text-[#0A3D45]/70">{code.note}</p>
                      ) : null}
                    </div>
                    {code.active ? (
                      <button
                        type="button"
                        className="tide-btn-secondary text-sm"
                        disabled={pending}
                        onClick={() => turnOff(code.id)}
                      >
                        Turn off
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
