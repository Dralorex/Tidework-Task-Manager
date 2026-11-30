import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminCodesPanel } from "@/app/components/admin-codes-panel";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isPlatformAdmin } from "@/lib/platform-admin";

export default async function AdminCodesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!isPlatformAdmin(user)) redirect("/app/profile");

  const codes = await prisma.promoCode.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href="/app/profile" className="text-sm text-[#0A3D45]/60 hover:underline">
        ← Profile
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Plan codes
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Create a code, then the workspace owner redeems it on that workspace’s
        billing page. Discount is a percent off the plan and seats. Months is
        how many bills stay discounted. Max uses is how many workspaces can
        redeem it. The end date is how long the code itself stays available.
      </p>
      <div className="mt-4 text-sm">
        <Link href="/app/moderation/avatars" className="text-[#0A3D45]/70 underline underline-offset-2">
          Avatar review
        </Link>
      </div>
      <div className="mt-8">
        <AdminCodesPanel
          codes={codes.map((code) => ({
            id: code.id,
            code: code.code,
            kind: code.kind,
            discountPercent: code.discountPercent,
            durationMonths: code.durationMonths,
            maxRedemptions: code.maxRedemptions,
            redemptionCount: code.redemptionCount,
            active: code.active,
            expiresAt: code.expiresAt?.toISOString() ?? null,
            note: code.note,
          }))}
        />
      </div>
    </main>
  );
}
