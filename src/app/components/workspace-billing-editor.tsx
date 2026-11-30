"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  applyWorkspaceBillingAction,
  createCompCodeAction,
  previewBillingChangeAction,
  redeemPlanCodeAction,
  saveBillingLocationAction,
} from "@/app/actions/billing";
import { formatUsdFromCents, PLANS, type PlanId } from "@/lib/plans";

const CHOICES: PlanId[] = ["TEAM", "BUSINESS", "ENTERPRISE"];

type Props = {
  workspaceId: string;
  currentPlan: PlanId;
  currentSeats: number;
  memberCount: number;
  country: string;
  region: string;
  periodEnd: string | null;
  pendingNote: string | null;
  comped: boolean;
  canMintCodes: boolean;
};

export function WorkspaceBillingEditor({
  workspaceId,
  currentPlan,
  currentSeats,
  memberCount,
  country,
  region,
  periodEnd,
  pendingNote,
  comped,
  canMintCodes,
}: Props) {
  const [plan, setPlan] = useState<PlanId>(
    currentPlan === "FREE" ? "TEAM" : currentPlan,
  );
  const [seats, setSeats] = useState(Math.max(currentSeats, memberCount, 5));
  const [locCountry, setLocCountry] = useState(country);
  const [locRegion, setLocRegion] = useState(region);
  const [autoClose, setAutoClose] = useState(false);
  const [code, setCode] = useState("");
  const [applyCodeHere, setApplyCodeHere] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [quote, setQuote] = useState<{
    dueTodayCents: number;
    nextRenewalCents: number;
    taxDueCents: number | null;
    taxNextCents: number | null;
    deferredNote: string | null;
  } | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function preview() {
    setError(null);
    startTransition(async () => {
      const result = await previewBillingChangeAction({
        workspaceId,
        plan,
        seats,
        country: locCountry,
        region: locRegion,
      });
      if (!result.ok) {
        setQuote(null);
        setError(result.error);
        return;
      }
      setQuote(result);
    });
  }

  function saveLocation() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("country", locCountry);
      fd.set("region", locRegion);
      const result = await saveBillingLocationAction(null, fd);
      if (!result.ok) setError(result.error);
      else setNote(result.message ?? "Saved.");
    });
  }

  function apply() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("plan", plan);
      fd.set("seats", String(seats));
      if (autoClose) fd.set("autoClose", "on");
      const result = await applyWorkspaceBillingAction(null, fd);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.url) {
        window.location.href = result.url;
        return;
      }
      setNote(result.message ?? "Updated.");
      router.refresh();
      preview();
    });
  }

  const max = PLANS[plan].maxSeats;

  function redeem() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("code", code);
      const result = await redeemPlanCodeAction(null, fd);
      if (!result.ok) setError(result.error);
      else {
        setNote(result.message ?? "Code applied.");
        setCode("");
        router.refresh();
      }
    });
  }

  function mint() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      if (applyCodeHere) fd.set("applyHere", "on");
      const result = await createCompCodeAction(null, fd);
      if (!result.ok) setError(result.error);
      else {
        setNote(result.message ?? "Code created.");
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-6">
      {comped ? (
        <p className="rounded-md bg-[#0A3D45]/8 px-3 py-2 text-sm text-[#0A3D45]">
          A plan code covers this workspace. Team, Business, and Enterprise
          stay free. Confirm a plan below to switch. Nothing is charged.
        </p>
      ) : null}
      {pendingNote ? (
        <p className="rounded-md bg-[#0A3D45]/8 px-3 py-2 text-sm text-[#0A3D45]">
          {pendingNote}
          {periodEnd
            ? ` Takes effect ${new Date(periodEnd).toLocaleDateString()}.`
            : ""}
        </p>
      ) : null}

      <section className="tide-panel space-y-3 p-4">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Plan code
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          A one-time code unlocks every plan on this workspace at no charge.
          Each code works once.
        </p>
        {comped ? null : (
          <div className="flex flex-wrap gap-2">
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="ROWGON-••••••••"
              autoCapitalize="characters"
              spellCheck={false}
              className="tide-input min-w-[14rem] font-mono uppercase"
              aria-label="Plan code"
            />
            <button
              type="button"
              className="tide-btn-primary text-sm"
              onClick={redeem}
              disabled={pending || code.trim().length === 0}
            >
              Redeem
            </button>
          </div>
        )}
        {canMintCodes ? (
          <div className="space-y-2 border-t border-[#0A3D45]/10 pt-3">
            <p className="text-sm text-[#0A3D45]/70">
              Create a one-time code. It is shown once on this page.
            </p>
            {comped ? null : (
              <label className="flex items-center gap-2 text-sm text-[#0A3D45]">
                <input
                  type="checkbox"
                  checked={applyCodeHere}
                  onChange={(event) => setApplyCodeHere(event.target.checked)}
                />
                Use it on this workspace
              </label>
            )}
            <button
              type="button"
              className="tide-btn-secondary text-sm"
              onClick={mint}
              disabled={pending}
            >
              Create one-time code
            </button>
          </div>
        ) : null}
      </section>

      <section className="tide-panel space-y-3 p-4">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Billing location
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          Country and state are used for the tax estimate. Checkout uses the
          same calculation.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={locCountry}
            onChange={(event) => setLocCountry(event.target.value)}
            placeholder="US"
            maxLength={2}
            className="tide-input w-24"
            aria-label="Country"
          />
          <input
            value={locRegion}
            onChange={(event) => setLocRegion(event.target.value)}
            placeholder="UT"
            className="tide-input w-28"
            aria-label="State or region"
          />
          <button type="button" className="tide-btn-secondary text-sm" onClick={saveLocation} disabled={pending}>
            Save location
          </button>
        </div>
      </section>

      <section className="tide-panel space-y-3 p-4">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Plan and seats
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          People 1–5 are included. A plan can be taken with no extra seats.
          You currently have {memberCount} {memberCount === 1 ? "member" : "members"}.
        </p>
        <div className="flex flex-wrap gap-2">
          {CHOICES.map((choice) => (
            <button
              key={choice}
              type="button"
              onClick={() => setPlan(choice)}
              className={
                plan === choice ? "tide-btn-primary text-sm" : "tide-btn-secondary text-sm"
              }
            >
              {PLANS[choice].name} · {formatUsdFromCents(PLANS[choice].baseMonthlyCents)}/mo
            </button>
          ))}
        </div>
        <label className="block text-sm text-[#0A3D45]">
          Seats
          <input
            type="number"
            min={5}
            max={max ?? undefined}
            value={seats}
            onChange={(event) => setSeats(Number(event.target.value))}
            className="tide-input mt-1 w-28"
          />
        </label>
        {plan === "ENTERPRISE" ? (
          <label className="flex items-center gap-2 text-sm text-[#0A3D45]">
            <input
              type="checkbox"
              checked={autoClose}
              onChange={(event) => setAutoClose(event.target.checked)}
            />
            Auto-close empty seats at the next payment
          </label>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="tide-btn-secondary text-sm" onClick={preview} disabled={pending}>
            Estimate
          </button>
          <button type="button" className="tide-btn-primary text-sm" onClick={apply} disabled={pending}>
            Confirm
          </button>
        </div>
        {quote ? (
          <dl className="space-y-1 text-sm text-[#0A3D45]">
            <div className="flex justify-between gap-3">
              <dt>Due today</dt>
              <dd>
                {formatUsdFromCents(quote.dueTodayCents)}
                {quote.taxDueCents == null
                  ? ""
                  : ` + ${formatUsdFromCents(quote.taxDueCents)} tax`}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Next renewal</dt>
              <dd>
                {formatUsdFromCents(quote.nextRenewalCents)}
                {quote.taxNextCents == null
                  ? ""
                  : ` + ${formatUsdFromCents(quote.taxNextCents)} tax`}
              </dd>
            </div>
          </dl>
        ) : null}
        {quote && quote.taxDueCents == null && locCountry.trim() ? (
          <p className="text-xs text-[#0A3D45]/60">
            Tax is added once Stripe Tax can calculate this location.
          </p>
        ) : null}
        {quote?.deferredNote ? (
          <p className="text-sm text-[#0A3D45]/80">{quote.deferredNote}</p>
        ) : null}
        {!locCountry.trim() ? (
          <p className="text-xs text-[#0A3D45]/60">
            Tax is added once a billing location is set.
          </p>
        ) : null}
      </section>

      {error ? (
        <p className="text-sm text-[#E85D4C]" role="alert">
          {error}
        </p>
      ) : null}
      {note ? <p className="text-sm text-[#0A3D45]">{note}</p> : null}
    </div>
  );
}
