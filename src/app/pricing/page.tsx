import Link from "next/link";
import { PlanCards } from "@/app/components/plan-cards";
import { PublicNav } from "@/app/components/public-nav";
import { SeatCalculator } from "@/app/components/seat-calculator";
import {
  chatStorageLabel,
  customRoleLabel,
  formatUsdFromCents,
  groupChatLabel,
  monthlyTotalCents,
  PLAN_IDS,
  PLANS,
  SEAT_PRICE_TIERS,
  seatCapLabel,
  seatLadderSummary,
  taskHistoryLabel,
} from "@/lib/plans";

const EXAMPLES = [
  { label: "10 people on Free", plan: "FREE" as const, seats: 10 },
  { label: "10-person Team", plan: "TEAM" as const, seats: 10 },
  { label: "Team at 25 seats", plan: "TEAM" as const, seats: 25 },
  { label: "Business with 50 seats", plan: "BUSINESS" as const, seats: 50 },
  { label: "Enterprise with 200 seats", plan: "ENTERPRISE" as const, seats: 200 },
];

export const metadata = {
  title: "Pricing",
  description:
    "Rowgon plans, included seats, and extra-seat pricing for Free, Team, Business, and Enterprise.",
};

export default function PricingPage() {
  return (
    <main className="tide-wave-bg min-h-screen">
      <div className="mx-auto max-w-5xl px-6 pb-16 pt-8">
        <PublicNav />
        <h1 className="mt-10 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
          Pricing
        </h1>
        <p className="mt-3 max-w-3xl text-[#0A3D45]/75">
          Every plan includes 5 seats. {seatLadderSummary()} Free can buy seats
          6–10 and stay on Free. Ten people on Free is{" "}
          {formatUsdFromCents(monthlyTotalCents("FREE", 10))}/mo. An 11th person
          needs Team.
        </p>

        <section className="mt-8">
          <PlanCards />
        </section>

        <section className="tide-panel mt-8 p-5">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            Extra seats
          </h2>
          <ul className="mt-3 space-y-1 text-sm text-[#0A3D45]/75">
            {SEAT_PRICE_TIERS.map((tier) => (
              <li key={tier.from}>
                Seats {tier.from}
                {tier.to == null ? " and up" : `–${tier.to}`}:{" "}
                {tier.monthlyCents === 0
                  ? "included"
                  : `${formatUsdFromCents(tier.monthlyCents)} each per month`}
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-8">
          <SeatCalculator />
        </div>

        <section className="tide-panel mt-8 p-5">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            Worked examples
          </h2>
          <ul className="mt-3 space-y-1 text-sm text-[#0A3D45]/75">
            {EXAMPLES.map((example) => (
              <li key={example.label}>
                {example.label}:{" "}
                {formatUsdFromCents(monthlyTotalCents(example.plan, example.seats))}
                /mo
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8 overflow-x-auto">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            Compare plans
          </h2>
          <table className="mt-4 w-full min-w-[40rem] border-collapse text-left text-sm text-[#0A3D45]">
            <thead>
              <tr className="border-b border-[#0A3D45]/15">
                <th className="py-2 pr-3 font-semibold">Feature</th>
                {PLAN_IDS.map((id) => (
                  <th key={id} className="py-2 pr-3 font-semibold">
                    {PLANS[id].name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <CompareRow
                label="Monthly base"
                values={PLAN_IDS.map((id) =>
                  formatUsdFromCents(PLANS[id].baseMonthlyCents),
                )}
              />
              <CompareRow
                label="Workspaces"
                values={PLAN_IDS.map((id) =>
                  id === "FREE" ? "1 workspace" : "Included",
                )}
              />
              <CompareRow
                label="Seats"
                values={PLAN_IDS.map((id) => `5 included · ${seatCapLabel(id)}`)}
              />
              <CompareRow
                label="Claim, submit, review, approve"
                values={PLAN_IDS.map(() => "Included")}
              />
              <CompareRow
                label="Nested folders"
                values={PLAN_IDS.map(() => "Included")}
              />
              <CompareRow
                label="Custom roles"
                values={PLAN_IDS.map((id) => customRoleLabel(id))}
              />
              <CompareRow
                label="Urgency sorting"
                values={PLAN_IDS.map(() => "Included")}
              />
              <CompareRow
                label="Completion and review notes"
                values={PLAN_IDS.map(() => "Included")}
              />
              <CompareRow
                label="Group chats"
                values={PLAN_IDS.map((id) => groupChatLabel(id))}
              />
              <CompareRow
                label="Task history at 5 seats"
                values={PLAN_IDS.map((id) => taskHistoryLabel(id))}
              />
              <CompareRow
                label="Workspace chat storage"
                values={PLAN_IDS.map((id) => chatStorageLabel(id))}
              />
              <CompareRow
                label="Chat file sharing"
                values={PLAN_IDS.map(() => "Coming")}
              />
            </tbody>
          </table>
          <p className="mt-3 text-sm text-[#0A3D45]/65">
            Task history adds 8 MB for each billed seat. Task discussion counts
            toward task storage. Free includes 1 workspace. Chat file sharing is
            planned and is not available yet.
          </p>
        </section>

        <p className="mt-8">
          <Link href="/signup" className="tide-btn-primary">
            Get started
          </Link>
        </p>
      </div>
    </main>
  );
}

function CompareRow({ label, values }: { label: string; values: string[] }) {
  return (
    <tr className="border-b border-[#0A3D45]/10">
      <th className="py-2 pr-3 font-medium">{label}</th>
      {values.map((value, index) => (
        <td key={`${label}-${index}`} className="py-2 pr-3">
          {value}
        </td>
      ))}
    </tr>
  );
}
