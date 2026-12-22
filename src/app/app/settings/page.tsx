import { redirect } from "next/navigation";
import { SettingsChrome } from "@/app/components/settings-chrome";
import { SettingsLinkRow } from "@/app/components/settings-link-row";
import { getCurrentUser } from "@/lib/auth";
import { parseQuickSettings, QUICK_SETTING_LINKS } from "@/lib/quick-settings";

export const metadata = {
  title: "Settings",
  description: "App preferences for this account.",
};

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const quick = parseQuickSettings(user.quickSettingsJson);

  return (
    <SettingsChrome title="Settings">
      <p className="text-sm text-[color:var(--tide-deep)]/65">
        App preferences for this account. Each item opens on its own page.
      </p>
      <div className="mt-6 space-y-2">
        {QUICK_SETTING_LINKS.map((item) => (
          <SettingsLinkRow
            key={item.id}
            id={item.id}
            label={item.label}
            href={item.href}
            checked={quick[item.id]}
          />
        ))}
      </div>
    </SettingsChrome>
  );
}
