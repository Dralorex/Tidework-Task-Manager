import Link from "next/link";
import { redirect } from "next/navigation";
import { EmailPreferencesForm } from "@/app/components/email-preferences-form";
import { getCurrentUser } from "@/lib/auth";

export const metadata = {
  title: "Email preferences",
  description: "Choose which Rowgon emails you receive.",
};

export default async function EmailPreferencesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href="/app/profile" className="text-sm text-[#0A3D45]/60 hover:underline">
        ← Profile
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Email preferences
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Choose which Rowgon mail this account receives. The link in each email opens this page.
      </p>
      <div className="mt-8">
        <EmailPreferencesForm
          digest={user.weeklyDigestEnabled}
          renewals={user.emailRenewals}
          billing={user.emailBillingAlerts}
          hasEmail={Boolean(user.email)}
        />
      </div>
    </main>
  );
}
