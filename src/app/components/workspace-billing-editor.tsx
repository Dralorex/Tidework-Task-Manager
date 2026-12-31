"use client";

import { BILLING_CHARGE_LABEL, type BillingCharge } from "@/lib/billing-quote";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  applyWorkspaceBillingAction,
  lookupDeviceRegionAction,
  previewBillingChangeAction,
  redeemPlanCodeAction,
  saveBillingLocationAction,
} from "@/app/actions/billing";
import { PageInfoTip } from "@/app/components/page-info-tip";
import {
  checkoutQuoteError,
  formatUsdFromCents,
  PLANS,
  seatCapLabel,
  seatLadderSummary,
  type PlanId,
} from "@/lib/plans";
import { taxLabel, type TaxUse } from "@/lib/tax-place";
import { isNextRedirectError } from "@/lib/next-redirect";

const PAID_CHOICES: PlanId[] = ["TEAM", "BUSINESS", "ENTERPRISE"];

function taxExtra(cents: number | null, country: string): string {
  if (cents == null || cents <= 0) return "";
  return ` + ${formatUsdFromCents(cents)} ${taxLabel(country)}`;
}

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
  codeApplied: boolean;
  locationDetected: boolean;
  taxUse: TaxUse;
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
  codeApplied,
  locationDetected,
  taxUse: initialTaxUse,
}: Props) {
  const choices: PlanId[] =
    currentPlan === "FREE" ? ["FREE", ...PAID_CHOICES] : PAID_CHOICES;
  const [plan, setPlan] = useState<PlanId>(currentPlan);
  const [seats, setSeats] = useState(Math.max(currentSeats, memberCount, 5));
  const [locCountry, setLocCountry] = useState(country);
  const [locRegion, setLocRegion] = useState(region);
  const [fromDevice, setFromDevice] = useState(locationDetected);
  const [autoClose, setAutoClose] = useState(false);
  const [taxUse, setTaxUse] = useState<TaxUse>(initialTaxUse);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeJustApplied, setCodeJustApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [quote, setQuote] = useState<{
    dueTodayCents: number;
    charge: BillingCharge;
    nextRenewalCents: number;
    taxDueCents: number | null;
    taxNextCents: number | null;
    deferredNote: string | null;
  } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const locationSaveSeq = useRef(0);
  const quoteSeq = useRef(0);
  const billingLock = useRef(false);

  useEffect(() => {
    function clearCode() {
      setCode("");
    }
    window.addEventListener("pagehide", clearCode);
    function onVisibility() {
      if (document.visibilityState === "hidden") clearCode();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearCode();
      window.removeEventListener("pagehide", clearCode);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (locCountry.trim()) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) return;
    let cancel = false;
    navigator.geolocation.getCurrentPosition(
      (position) => {
        void lookupDeviceRegionAction(
          position.coords.latitude,
          position.coords.longitude,
        ).then((found) => {
          if (cancel || !found) return;
          setLocCountry((current) => current.trim() || found.country);
          setLocRegion((current) => current.trim() || found.region);
          setFromDevice(true);
        });
      },
      () => undefined,
      { enableHighAccuracy: false, maximumAge: 30 * 60 * 1000, timeout: 8000 },
    );
    return () => {
      cancel = true;
    };
  }, [locCountry]);

  useEffect(() => {
    const country = locCountry.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) return;
    const timer = window.setTimeout(() => {
      const seq = ++locationSaveSeq.current;
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("country", country);
      fd.set("region", locRegion.trim());
      void saveBillingLocationAction(null, fd).then((result) => {
        if (seq !== locationSaveSeq.current) return;
        if (!result || !result.ok) {
          setNote(null);
          setCodeError(null);
          setError(result?.error ?? "Could not save the billing location. Try again.");
        } else {
          setCodeError(null);
        }
      }).catch(() => {
        if (seq !== locationSaveSeq.current) return;
        setNote(null);
        setError("Could not save the billing location. Try again.");
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [workspaceId, locCountry, locRegion]);

  const seatError = checkoutQuoteError(plan, seats, memberCount);
  const checkoutBlocked = Boolean(seatError);

  useEffect(() => {
    if (seatError) return;
    let cancel = false;
    const timer = window.setTimeout(() => {
      const seq = ++quoteSeq.current;
      setQuoting(true);
      void previewBillingChangeAction({
        workspaceId,
        plan,
        seats,
        country: locCountry,
        region: locRegion,
        taxUse,
      }).then((result) => {
        if (cancel || seq !== quoteSeq.current) return;
        setQuoting(false);
        if (!result.ok) {
          setQuote(null);
          setQuoteError(result.error);
          return;
        }
        setQuoteError(null);
        setQuote(result);
      }).catch(() => {
        if (cancel || seq !== quoteSeq.current) return;
        setQuoting(false);
        setQuote(null);
        setQuoteError("Could not update the billing total. Try again.");
      });
    }, 300);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [workspaceId, plan, seats, memberCount, locCountry, locRegion, taxUse, seatError]);

  function apply() {
    if (billingLock.current) return;
    billingLock.current = true;
    setError(null);
    setNote(null);
    setCodeError(null);
    setCodeJustApplied(false);
    startTransition(async () => {
      let navigating = false;
      try {
        const fd = new FormData();
        fd.set("workspaceId", workspaceId);
        fd.set("plan", plan);
        fd.set("seats", String(seats));
        fd.set("country", locCountry);
        fd.set("taxUse", taxUse);
        if (autoClose) fd.set("autoClose", "on");
        let result;
        try {
          result = await applyWorkspaceBillingAction(null, fd);
        } catch (error) {
          if (isNextRedirectError(error)) throw error;
          const message = "The payment page could not be opened. Try Checkout again.";
          setError(message);
          return;
        }
        if (!result.ok) {
          setError(result.error);
          return;
        }
        if (result.url) {
          navigating = true;
          window.location.href = result.url;
          return;
        }
        const message = result.message ?? "Updated.";
        setNote(message);
        try {
          router.refresh();
        } catch {
          setNote("Saved. Reload if the page does not update.");
        }
      } finally {
        if (!navigating) billingLock.current = false;
      }
    });
  }

  const max = PLANS[plan].maxSeats;

  function redeem() {
    if (billingLock.current) return;
    billingLock.current = true;
    setCodeError(null);
    setCodeJustApplied(false);
    setError(null);
    setNote(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("code", code);
      try {
        const result = await redeemPlanCodeAction(null, fd);
        if (!result.ok) {
          setCodeError(result.error);
          return;
        }
        setCode("");
        setCodeJustApplied(true);
        setQuoteError(null);
        setCodeError(null);
        try {
          router.refresh();
        } catch {
          setNote("Saved. Reload if the page does not update.");
        }
      } catch {
        setCodeError("Could not redeem that code. Try again.");
      } finally {
        billingLock.current = false;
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
        <h2 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Code
          <PageInfoTip text="Enter a known code. It will show the discount, and whether it lasts for a set number of months or does not end by months." />
        </h2>
        <div className="flex flex-wrap gap-2">
          <input
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              setCodeError(null);
            }}
            placeholder="Enter a code"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="tide-input min-w-0 flex-1"
            aria-label="Code"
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
        {codeError ? (
          <p className="text-sm text-[#E85D4C]" role="alert">
            {codeError}
          </p>
        ) : null}
        {(codeApplied || codeJustApplied) && !codeError ? (
          <p className="text-sm font-semibold text-[#1F7A4D]">Code Applied</p>
        ) : null}
      </section>

      <section className="tide-panel space-y-3 p-4">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Billing location
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          {fromDevice
            ? "Filled in from this device. Change the country or state if this place is wrong."
            : "Type a country and state if this device’s location is not filled in."}
          {" "}The cost of this change and the next renewal update as you change the plan, seats, or location.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={locCountry}
            onChange={(event) => setLocCountry(event.target.value.toUpperCase())}
            placeholder="US"
            maxLength={2}
            className="tide-input w-24"
            aria-label="Country"
          />
          <input
            value={locRegion}
            onChange={(event) => setLocRegion(event.target.value.toUpperCase())}
            placeholder="UT"
            className="tide-input w-28"
            aria-label="State or region"
          />
        </div>
      </section>

      <section className="tide-panel space-y-3 p-4">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Plan and seats
        </h2>
        <p className="text-sm text-[#0A3D45]/70">
          {seatLadderSummary()} {seatCapLabel(plan)}. A plan can be taken with
          no extra seats. You currently have {memberCount}{" "}
          {memberCount === 1 ? "member" : "members"}.
          {plan === "FREE"
            ? " On Free, seats 6–10 are $2.50 each, so 10 people on Free is $12.50/mo. An 11th person needs Team."
            : ""}
        </p>
        <div className="flex flex-wrap gap-2">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              onClick={() => {
                setPlan(choice);
                const cap = PLANS[choice].maxSeats;
                setSeats((current) => {
                  const covered = Math.max(current, memberCount, 5);
                  if (cap != null && memberCount <= cap) return Math.min(covered, cap);
                  return covered;
                });
              }}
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
            min={Math.max(5, memberCount)}
            max={max ?? undefined}
            value={seats}
            onChange={(event) => setSeats(Number(event.target.value))}
            className="tide-input mt-1 w-28"
          />
          {plan === "FREE" ? (
            <span className="mt-1 block text-xs text-[#0A3D45]/60">
              Seats 6–10 are $2.50 each. The Free tools stay the same.
            </span>
          ) : null}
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
        <fieldset className="space-y-2">
          <legend className="flex items-center gap-2 text-sm text-[#0A3D45]">
            Who is this for?
            <PageInfoTip text="Some places tax personal use and business use differently. Stripe uses this answer." />
          </legend>
          <label className="flex items-center gap-2 text-sm text-[#0A3D45]">
            <input
              type="radio"
              name="taxUse"
              checked={taxUse === "personal"}
              onChange={() => setTaxUse("personal")}
            />
            Personal use
          </label>
          <label className="flex items-center gap-2 text-sm text-[#0A3D45]">
            <input
              type="radio"
              name="taxUse"
              checked={taxUse === "business"}
              onChange={() => setTaxUse("business")}
            />
            A business
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="tide-btn-primary text-sm"
            onClick={apply}
            disabled={pending || checkoutBlocked || quoting}
          >
            {plan === "FREE" && seats <= 5 ? "Save" : "Checkout"}
          </button>
          {quoting && !checkoutBlocked ? (
            <span className="self-center text-xs text-[#0A3D45]/60">Updating total…</span>
          ) : null}
        </div>
        {quote && !checkoutBlocked ? (
          <dl className="space-y-1 text-sm text-[#0A3D45]">
            <div className="flex justify-between gap-3">
              <dt>{BILLING_CHARGE_LABEL[quote.charge]}</dt>
              <dd>
                {formatUsdFromCents(quote.dueTodayCents)}
                {taxExtra(quote.taxDueCents, locCountry)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Next renewal</dt>
              <dd>
                {formatUsdFromCents(quote.nextRenewalCents)}
                {taxExtra(quote.taxNextCents, locCountry)}
              </dd>
            </div>
          </dl>
        ) : null}
        {quote?.deferredNote && !checkoutBlocked ? (
          <p className="text-sm text-[#0A3D45]/80">{quote.deferredNote}</p>
        ) : null}
        {seatError || quoteError ? (
          <p className="text-sm text-[#E85D4C]" role="alert">
            {seatError ?? quoteError}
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
