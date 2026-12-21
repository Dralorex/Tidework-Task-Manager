"use client";

import { useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";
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
  accounts: {
    key: string;
    account: string;
    count: number;
    workspaces: string[];
    uses: { workspace: string; redeemedAt: string }[];
  }[];
  active: boolean;
  expiresAt: string | null;
  deactivatedAt: string | null;
  createdAt: string;
  redeemedAt: string | null;
  note: string | null;
};

const fieldClass = "tide-input tide-code-field";

function denverDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "America/Denver",
  });
}

function digitsOnly(value: string, maxLength: number) {
  return value.replace(/\D/g, "").slice(0, maxLength);
}

function FieldLabel({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0 text-sm text-[#0A3D45]">
      {label}
      {children}
    </label>
  );
}

function DiscountField() {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const mirrorRef = useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = useState(0);

  useLayoutEffect(() => {
    setTextWidth(mirrorRef.current?.getBoundingClientRect().width ?? 0);
  }, [value]);

  return (
    <FieldLabel label="Discount %">
      <span className="relative mt-1 block min-w-0">
        <input
          name="discountPercent"
          inputMode="numeric"
          autoComplete="off"
          value={value}
          placeholder="1–100"
          onChange={(event) => {
            const digits = digitsOnly(event.target.value, 3);
            if (!digits) {
              setValue("");
              return;
            }
            setValue(String(Math.min(100, Number(digits))));
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className={fieldClass}
        />
        <span
          ref={mirrorRef}
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 whitespace-pre text-sm"
        >
          {value}
        </span>
        {value ? (
          <span
            aria-hidden
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-sm ${
              focused ? "tide-input-hint" : ""
            }`}
            style={{ left: `calc(0.9rem + ${textWidth}px)` }}
          >
            %
          </span>
        ) : null}
      </span>
    </FieldLabel>
  );
}

function RedeemByField() {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const showDate = focused || value !== "";

  return (
    <FieldLabel label="Last Day to Redeem">
      <input
        name="expiresOn"
        type={showDate ? "date" : "text"}
        value={value}
        placeholder="Click to select date"
        onPointerDown={(event) => {
          event.currentTarget.type = "date";
        }}
        onChange={(event) => setValue(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={`${fieldClass} mt-1`}
      />
    </FieldLabel>
  );
}

export function AdminCodesPanel({ codes }: { codes: AdminCodeRow[] }) {
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [pending, startTransition] = useTransition();

  function create(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await createAdminCodeAction(null, formData);
      if (!result.ok) setError(result.error);
      else {
        setNote(result.message);
        setFormKey((key) => key + 1);
      }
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
    <div className="min-w-0 space-y-8">
      <form
        key={formKey}
        action={create}
        className="tide-panel min-w-0 space-y-4 overflow-x-hidden p-5"
      >
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
          New code
        </h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <FieldLabel label="Code">
            <input
              name="code"
              maxLength={24}
              placeholder="Leave blank to generate one"
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className={`${fieldClass} mt-1`}
            />
          </FieldLabel>
          <DiscountField />
          <FieldLabel label="Max Uses">
            <input
              name="maxUses"
              inputMode="numeric"
              autoComplete="off"
              placeholder="0=Unlimited Uses"
              onInput={(event) => {
                event.currentTarget.value = digitsOnly(event.currentTarget.value, 10);
              }}
              className={`${fieldClass} mt-1`}
            />
          </FieldLabel>
          <FieldLabel label="Uses per person">
            <input
              name="maxPerUser"
              inputMode="numeric"
              autoComplete="off"
              placeholder="0=Unlimited Uses"
              onInput={(event) => {
                event.currentTarget.value = digitsOnly(event.currentTarget.value, 10);
              }}
              className={`${fieldClass} mt-1`}
            />
          </FieldLabel>
          <FieldLabel label="Monthly Duration">
            <input
              name="durationMonths"
              inputMode="numeric"
              autoComplete="off"
              placeholder="0–60"
              onInput={(event) => {
                event.currentTarget.value = digitsOnly(event.currentTarget.value, 3);
              }}
              className={`${fieldClass} mt-1`}
            />
          </FieldLabel>
          <RedeemByField />
          <FieldLabel label="Note">
            <input
              name="note"
              placeholder="Optional"
              autoComplete="off"
              className={`${fieldClass} mt-1`}
            />
          </FieldLabel>
        </div>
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
              const expired = Boolean(
                code.expiresAt && new Date(code.expiresAt).getTime() <= Date.now(),
              );
              const open = code.active && !expired;
              const duration =
                code.durationMonths <= 0
                  ? "doesn’t expire by months"
                  : `${code.durationMonths} ${code.durationMonths === 1 ? "month" : "months"}`;
              const uses =
                code.maxRedemptions <= 0
                  ? `${code.redemptionCount} uses · unlimited`
                  : `${code.redemptionCount} / ${code.maxRedemptions} uses`;
              return (
                <li key={code.id} className="tide-panel p-4 text-sm text-[#0A3D45]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-base font-semibold break-all">{code.code}</p>
                      <p className="mt-1 text-[#0A3D45]/75">
                        {code.kind === "all_plans"
                          ? "Older free-enterprise pass"
                          : `${code.discountPercent}% off · ${duration}`}
                        {" · "}
                        {uses}
                        {" · "}
                        {code.maxPerUser <= 0 ? "unlimited per person" : `${code.maxPerUser} per person`}
                      </p>
                      <p className="text-[#0A3D45]/60">
                        Started {denverDate(code.createdAt)}
                        {code.deactivatedAt
                          ? ` · Turned off ${denverDate(code.deactivatedAt)}`
                          : code.expiresAt
                            ? expired
                              ? ` · Last day to redeem was ${denverDate(code.expiresAt)}`
                              : ` · Last day to redeem ${denverDate(code.expiresAt)}`
                            : " · No last day to redeem"}
                        {code.redeemedAt ? ` · Last used ${denverDate(code.redeemedAt)}` : ""}
                        {open ? "" : " · Closed"}
                      </p>
                      {code.accounts.length === 0 ? (
                        <p className="text-[#0A3D45]/60">No account has used this yet.</p>
                      ) : (
                        <ul className="mt-2 space-y-1 text-[#0A3D45]/75">
                          {code.accounts.map((account) => (
                            <li key={account.key}>
                              {account.account} has used it {account.count}{" "}
                              {account.count === 1 ? "time" : "times"}
                              {account.uses.map((use) => (
                                <span key={`${account.key}-${use.redeemedAt}-${use.workspace}`}>
                                  {" "}
                                  · {use.workspace || "Workspace"} on {denverDate(use.redeemedAt)}
                                </span>
                              ))}
                            </li>
                          ))}
                        </ul>
                      )}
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
