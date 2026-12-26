"use client";

import { useMemo, useState } from "react";
import {
  checkoutSeatError,
  formatUsdFromCents,
  monthlyTotalCents,
  PLAN_IDS,
  PLANS,
  seatCapLabel,
  type PlanId,
} from "@/lib/plans";

export function SeatCalculator() {
  const [plan, setPlan] = useState<PlanId>("TEAM");
  const [seats, setSeats] = useState(10);
  const count = Number.isFinite(seats) ? Math.max(0, Math.floor(seats)) : 0;
  const max = PLANS[plan].maxSeats;
  const error = checkoutSeatError(plan, count, 1);
  const total = useMemo(
    () => (error ? null : monthlyTotalCents(plan, count)),
    [error, plan, count],
  );

  return (
    <section className="tide-panel p-5">
      <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
        Seat calculator
      </h2>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        The monthly total updates from the same seat prices Billing uses.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {PLAN_IDS.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setPlan(id);
              const cap = PLANS[id].maxSeats;
              if (cap != null) setSeats((current) => Math.min(current, cap));
            }}
            className={
              plan === id ? "tide-btn-primary text-sm" : "tide-btn-secondary text-sm"
            }
          >
            {PLANS[id].name}
          </button>
        ))}
      </div>
      <label className="mt-4 block text-sm text-[#0A3D45]">
        Seats
        <input
          type="number"
          min={1}
          max={max ?? undefined}
          value={seats}
          onChange={(event) => setSeats(Number(event.target.value))}
          className="tide-input mt-1 w-28"
        />
      </label>
      <p className="mt-2 text-xs text-[#0A3D45]/60">{seatCapLabel(plan)}</p>
      {error ? (
        <p className="mt-3 text-sm text-[#9b2f22]">{error}</p>
      ) : (
        <p className="mt-3 text-lg font-semibold text-[#0A3D45]">
          {formatUsdFromCents(total ?? 0)}/mo
        </p>
      )}
    </section>
  );
}
