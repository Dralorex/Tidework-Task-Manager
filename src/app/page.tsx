import Link from "next/link";
import { redirect } from "next/navigation";
import { PlanCards, PricingLink } from "@/app/components/plan-cards";
import { ProductPreview } from "@/app/components/product-preview";
import { PublicNav } from "@/app/components/public-nav";
import { getCurrentUser } from "@/lib/auth";
import {
  formatUsdFromCents,
  monthlyTotalCents,
  PLANS,
  seatLadderSummary,
} from "@/lib/plans";

export const metadata = {
  title: { absolute: "Rowgon — Team tasks" },
  description:
    "Claim the work, check it, and approve it. Nested folders and urgency sorting keep the next task obvious.",
};

export default async function HomePage() {
  const user = await getCurrentUser();
  if (user) redirect("/app");

  return (
    <main className="tide-wave-bg relative min-h-screen overflow-hidden">
      <div
        aria-hidden
        className="home-wave pointer-events-none absolute inset-x-0 bottom-0 h-[42vh] opacity-40"
        style={{
          background:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 320' preserveAspectRatio='none'%3E%3Cpath fill='%231a7a82' fill-opacity='0.35' d='M0,192L48,176C96,160,192,128,288,133.3C384,139,480,181,576,186.7C672,192,768,160,864,144C960,128,1056,128,1152,149.3C1248,171,1344,213,1392,234.7L1440,256L1440,320L1392,320C1344,320,1248,320,1152,320C1056,320,960,320,864,320C768,320,672,320,576,320C480,320,384,320,288,320C192,320,96,320,48,320L0,320Z'%3E%3C/path%3E%3Cpath fill='%233dbeab' fill-opacity='0.45' d='M0,256L60,240C120,224,240,192,360,181.3C480,171,600,181,720,192C840,203,960,213,1080,208C1200,203,1320,181,1380,170.7L1440,160L1440,320L1380,320C1320,320,1200,320,1080,320C960,320,840,320,720,320C600,320,480,320,360,320C240,320,120,320,60,320L0,320Z'%3E%3C/path%3E%3C/svg%3E\") bottom center / 100% 100% no-repeat",
        }}
      />

      <div className="relative mx-auto flex min-h-screen max-w-5xl flex-col px-6 pb-16 pt-8">
        <PublicNav />

        <section className="mt-12 max-w-3xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-[#0A3D45]/60">
            Team tasks for a solo operator or a company
          </p>
          <h1 className="mt-3 font-[family-name:var(--font-display)] text-4xl font-medium leading-tight text-[#0A3D45] sm:text-5xl">
            Claim the work, check it, and approve it.
          </h1>
          <p className="mt-4 max-w-2xl text-lg text-[#0A3D45]/75">
            Rowgon is a workspace for teams. People pick up tasks, do the work,
            submit it for review, and a reviewer approves it. Nested folders and
            urgency sorting keep the next task obvious.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/signup" className="tide-btn-primary">
              Get started
            </Link>
            <PricingLink />
          </div>
        </section>

        <section className="mt-12 grid gap-4 md:grid-cols-2">
          <article className="tide-panel p-5">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Claim, do, submit, review, approve
            </h2>
            <p className="mt-2 text-sm text-[#0A3D45]/75">
              Work is picked up and checked. Completion and review notes stay
              with the task.
            </p>
          </article>
          <article className="tide-panel p-5">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Folders and custom roles
            </h2>
            <p className="mt-2 text-sm text-[#0A3D45]/75">
              Nest folders, then set who can view, claim, and review in each
              folder.
            </p>
          </article>
          <article className="tide-panel p-5">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Urgency sorting
            </h2>
            <p className="mt-2 text-sm text-[#0A3D45]/75">
              Priority and due date combine into a score, so the next task rises
              to the top.
            </p>
          </article>
          <article className="tide-panel p-5">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Price
            </h2>
            <p className="mt-2 text-sm text-[#0A3D45]/75">
              Free is {formatUsdFromCents(PLANS.FREE.baseMonthlyCents)}. Team is{" "}
              {formatUsdFromCents(PLANS.TEAM.baseMonthlyCents)}/mo, Business is{" "}
              {formatUsdFromCents(PLANS.BUSINESS.baseMonthlyCents)}/mo, and
              Enterprise is {formatUsdFromCents(PLANS.ENTERPRISE.baseMonthlyCents)}
              /mo. Each plan includes 5 seats.
            </p>
          </article>
        </section>

        <section className="mt-12">
          <ProductPreview />
        </section>

        <section className="mt-12">
          <h2 className="font-[family-name:var(--font-display)] text-3xl text-[#0A3D45]">
            Plans
          </h2>
          <p className="mt-2 max-w-3xl text-sm text-[#0A3D45]/75">
            {seatLadderSummary()} Free can buy seats 6–10 and stay on Free. Ten
            people on Free is {formatUsdFromCents(monthlyTotalCents("FREE", 10))}
            /mo. An 11th person needs Team.
          </p>
          <div className="mt-5">
            <PlanCards />
          </div>
        </section>
      </div>
    </main>
  );
}
