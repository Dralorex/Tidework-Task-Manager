import Link from "next/link";

type Props = {
  workspaceId: string;
  planName: string;
  plan: string;
  status: string;
  memberCount: number;
  seatQuantity: number;
  interval: string | null;
  periodEnd: string | null;
  inPaymentGrace: boolean;
  billingOk: boolean;
  isOwner: boolean;
  atCap: boolean;
  showLink?: boolean;
};

export function WorkspaceBillingPanel({
  workspaceId,
  planName,
  status,
  memberCount,
  seatQuantity,
  interval,
  periodEnd,
  inPaymentGrace,
  billingOk,
  isOwner,
  atCap,
  showLink = true,
}: Props) {
  return (
    <div className="tide-panel p-4">
      <h3 className="font-[family-name:var(--font-display)] text-lg text-[#0A3D45]">
        Billing
      </h3>
      <dl className="mt-3 space-y-1 text-sm text-[#0A3D45]/85">
        <div className="flex justify-between gap-2">
          <dt>Plan</dt>
          <dd className="font-medium">{planName}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Members / seats</dt>
          <dd className="font-medium">
            {memberCount} / {seatQuantity}
          </dd>
        </div>
        {interval ? (
          <div className="flex justify-between gap-2">
            <dt>Cadence</dt>
            <dd className="font-medium">{interval.toLowerCase()}</dd>
          </div>
        ) : null}
        {periodEnd ? (
          <div className="flex justify-between gap-2">
            <dt>Period ends</dt>
            <dd className="font-medium">
              {new Date(periodEnd).toLocaleDateString()}
            </dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-2">
          <dt>Status</dt>
          <dd className="font-medium">
            {status}
            {inPaymentGrace ? " (grace)" : ""}
          </dd>
        </div>
      </dl>
      {!billingOk ? (
        <p className="mt-3 rounded-md bg-[#E85D4C]/10 px-3 py-2 text-sm text-[#E85D4C]">
          Payment issue — update your card to keep paid features.
        </p>
      ) : null}
      {atCap && isOwner ? (
        <p className="mt-3 text-sm text-[#0A3D45]/80">
          You have hit a plan limit. Open billing to raise it.
        </p>
      ) : null}
      {isOwner && showLink ? (
        <Link
          href={`/app/w/${workspaceId}/billing`}
          className="tide-btn-primary mt-4 inline-flex w-full justify-center text-sm"
        >
          Billing
        </Link>
      ) : (
        <p className="mt-3 text-sm text-[#0A3D45]/60">
          Only the workspace owner or org master admin can change billing.
        </p>
      )}
    </div>
  );
}
