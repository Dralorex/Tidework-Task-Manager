import { compActive } from "@/lib/billing-quote";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { WorkspaceBillingEditor } from "@/app/components/workspace-billing-editor";
import { WorkspaceBillingPanel } from "@/app/components/workspace-billing-panel";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { isOwnerOnlyAction, requireMembership } from "@/lib/permissions";
import {
  chatStorageLabel,
  PLANS,
  seatCapLabel,
  seatLadderSummary,
  taskHistoryLabel,
  type PlanId,
} from "@/lib/plans";
import { percentDiscountActive } from "@/lib/promo-code";
import { parseTaxUse } from "@/lib/tax-place";
import { getStorageSnapshot } from "@/lib/storage-usage";
import { regionFromRequestHeaders } from "@/lib/request-region";

export const metadata = {
  title: "Billing",
  description: "Workspace plan, seats, and invoices.",
};

export default async function WorkspaceBillingPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  const org = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organizationId: true,
      organization: { select: { masterWorkspaceId: true } },
    },
  });
  const orgMasterAdmin =
    membership.role === "ADMIN" &&
    org?.organization?.masterWorkspaceId === workspaceId;
  if (!isOwnerOnlyAction(membership.role) && !orgMasterAdmin) {
    redirect(`/app/w/${workspaceId}`);
  }

  const ent = await getWorkspaceEntitlements(workspaceId);
  const storage = await getStorageSnapshot(workspaceId);
  const billing = await prisma.workspaceBilling.findUnique({
    where: { workspaceId },
  });
  const headerList = await headers();
  const detected = regionFromRequestHeaders(headerList);
  const savedCountry = billing?.billingCountry?.trim() ?? "";
  const country = savedCountry || detected.country;
  const region = savedCountry
    ? (billing?.billingRegion ?? "")
    : detected.region;

  const pendingBits = [
    billing?.pendingPlan ? PLANS[billing.pendingPlan].name : null,
    billing?.pendingSeatQuantity != null
      ? `${billing.pendingSeatQuantity} seats`
      : null,
  ].filter(Boolean);

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Link href={`/app/w/${workspaceId}`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← Workspace
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Billing
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        {ent.definition.name} · {ent.memberCount} members / {ent.seatQuantity} seats
        {org?.organizationId ? " · shared across this Enterprise group" : ""}
        {ent.status ? ` · ${ent.status}` : ""}
      </p>
      <div className="mt-6">
        <WorkspaceBillingPanel
          workspaceId={workspaceId}
          planName={ent.definition.name}
          plan={ent.plan}
          status={ent.status}
          memberCount={ent.memberCount}
          seatQuantity={ent.seatQuantity}
          interval={billing?.interval ?? null}
          periodEnd={billing?.currentPeriodEnd?.toISOString() ?? null}
          inPaymentGrace={ent.inPaymentGrace}
          billingOk={ent.billingOk}
          isOwner
          showLink={false}
          atCap={
            ent.definition.maxSeats != null &&
            ent.memberCount >= ent.definition.maxSeats
          }
        />
      </div>
      <div className="mt-6 space-y-3">
        <StorageBar
          label="Task history"
          used={storage.taskBytes}
          allowance={storage.taskAllowance}
        />
        <StorageBar
          label="Workspace chat"
          used={storage.chatBytes}
          allowance={storage.chatAllowance}
        />
      </div>
      <section className="tide-panel mt-6 p-4 text-sm text-[#0A3D45]/75">
        <h2 className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
          Seats and storage
        </h2>
        <p className="mt-2">{seatLadderSummary()}</p>
        <p className="mt-2">
          {ent.definition.name}: {seatCapLabel(ent.plan)}. Free can buy seats
          6–10 and stay on Free. An 11th person needs Team.
        </p>
        <p className="mt-2">
          Task history adds 8 MB for each billed seat. At 5 seats,{" "}
          {ent.definition.name} includes {taskHistoryLabel(ent.plan)}. Workspace
          chat storage is {chatStorageLabel(ent.plan)}. Chat file sharing is
          coming.
        </p>
        <p className="mt-2">
          <Link href="/pricing" className="underline underline-offset-2">
            Compare plans
          </Link>
        </p>
      </section>
      {ent.plan === "ENTERPRISE" ? (
        <p className="mt-4 text-sm">
          <Link
            href={`/app/w/${workspaceId}/enterprise`}
            className="text-[#0A3D45]/70 underline underline-offset-2"
          >
            Split top-level folders into workspaces
          </Link>
        </p>
      ) : null}
      <div className="mt-6">
        <WorkspaceBillingEditor
          workspaceId={workspaceId}
          currentPlan={ent.plan as PlanId}
          currentSeats={ent.seatQuantity}
          memberCount={ent.memberCount}
          country={country}
          region={region}
          locationDetected={!savedCountry && Boolean(detected.country)}
          periodEnd={billing?.currentPeriodEnd?.toISOString() ?? null}
          pendingNote={
            pendingBits.length > 0
              ? `Scheduled: ${pendingBits.join(", ")}.`
              : null
          }
          comped={Boolean(billing?.compAllPlans && !billing.discountEndsAt)}
          taxUse={parseTaxUse(billing?.taxUse)}
          codeApplied={compActive(billing) || percentDiscountActive(billing)}
        />
      </div>
    </main>
  );
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function StorageBar({
  label,
  used,
  allowance,
}: {
  label: string;
  used: number;
  allowance: number;
}) {
  const pct = allowance <= 0 ? 0 : Math.min(100, Math.round((used / allowance) * 100));
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm text-[#0A3D45]">
        <span>{label}</span>
        <span>
          {formatBytes(used)} / {formatBytes(allowance)}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-[#0A3D45]/10">
        <div
          className="h-full rounded-full bg-[#1a7a82]"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
