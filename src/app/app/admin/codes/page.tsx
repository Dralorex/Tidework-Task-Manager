import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminCodesPanel } from "@/app/components/admin-codes-panel";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { personLabel } from "@/lib/utils";

export const metadata = {
  title: "Plan codes",
  description: "Admin plan codes.",
};

function accountsForCode(
  redemptions: {
    userId: string | null;
    redeemedUsername: string;
    workspaceName: string;
    redeemedAt: Date;
    user: {
      username: string;
      nickname: string | null;
      deletedAt: Date | null;
      deletedUsername: string | null;
    } | null;
  }[],
) {
  const grouped = new Map<
    string,
    {
      key: string;
      account: string;
      count: number;
      workspaces: string[];
      uses: { workspace: string; redeemedAt: string }[];
    }
  >();
  for (const row of redemptions) {
    const key = row.userId ?? `name:${row.redeemedUsername}`;
    const account = row.user
      ? personLabel(row.user)
      : row.redeemedUsername || "Unknown account";
    const current = grouped.get(key) ?? {
      key,
      account,
      count: 0,
      workspaces: [],
      uses: [],
    };
    current.account = account;
    current.count += 1;
    if (row.workspaceName && !current.workspaces.includes(row.workspaceName)) {
      current.workspaces.push(row.workspaceName);
    }
    current.uses.push({
      workspace: row.workspaceName,
      redeemedAt: row.redeemedAt.toISOString(),
    });
    grouped.set(key, current);
  }
  return [...grouped.values()];
}

export default async function AdminCodesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!isPlatformAdmin(user)) redirect("/app/profile");

  const codes = await prisma.promoCode.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      redemptions: {
        orderBy: { redeemedAt: "desc" },
        include: {
          user: {
            select: {
              username: true,
              nickname: true,
              deletedAt: true,
              deletedUsername: true,
            },
          },
        },
      },
    },
  });

  return (
    <main className="mx-auto min-w-0 max-w-2xl overflow-x-hidden px-4 py-10">
      <Link href="/app/profile" className="text-sm text-[#0A3D45]/60 hover:underline">
        ← Profile
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Plan codes
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Each box shows a hint until you type. A code can be anything up to 24
        characters. Max uses and uses per person of 0, or an empty box, mean
        unlimited. Leaving one unlimited does not lift the others. The code
        stops when the first limit is reached. Monthly duration of 0, or an
        empty box, means the discount does not end by months. The last day to
        redeem stays open through that day in Denver. After that, the code
        stops working. Its uses and dates stay in the list.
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
            maxPerUser: code.maxPerUser,
            redemptionCount: code.redemptionCount,
            accounts: accountsForCode(code.redemptions),
            active: code.active,
            expiresAt: code.expiresAt?.toISOString() ?? null,
            deactivatedAt: code.deactivatedAt?.toISOString() ?? null,
            createdAt: code.createdAt.toISOString(),
            redeemedAt: code.redeemedAt?.toISOString() ?? null,
            note: code.note,
          }))}
        />
      </div>
    </main>
  );
}
