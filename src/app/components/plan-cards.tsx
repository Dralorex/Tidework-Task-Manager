import Link from "next/link";
import {
  chatStorageLabel,
  customRoleLabel,
  formatUsdFromCents,
  groupChatLabel,
  PLAN_IDS,
  PLANS,
  seatCapLabel,
  taskHistoryLabel,
} from "@/lib/plans";

export function PlanCards() {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {PLAN_IDS.map((id) => {
        const plan = PLANS[id];
        return (
          <article key={id} className="tide-panel p-5">
            <h3 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              {plan.name}
            </h3>
            <p className="mt-1 text-lg font-semibold text-[#0A3D45]">
              {formatUsdFromCents(plan.baseMonthlyCents)}/mo
            </p>
            <p className="mt-1 text-sm text-[#0A3D45]/70">
              5 seats included · {seatCapLabel(id)}
            </p>
            <ul className="mt-3 space-y-1 text-sm text-[#0A3D45]/75">
              <li>{customRoleLabel(id)}</li>
              <li>{groupChatLabel(id)}</li>
              <li>Task history {taskHistoryLabel(id)} at 5 seats</li>
              <li>Workspace chat {chatStorageLabel(id)}</li>
            </ul>
          </article>
        );
      })}
    </div>
  );
}

export function PricingLink() {
  return (
    <Link href="/pricing" className="tide-btn-secondary">
      Compare plans
    </Link>
  );
}
