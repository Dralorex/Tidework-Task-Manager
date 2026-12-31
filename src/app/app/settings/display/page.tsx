import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DisplayThemeSettings } from "@/app/components/display-theme-settings";
import { SettingsChrome } from "@/app/components/settings-chrome";
import { getCurrentUser } from "@/lib/auth";
import { parseQuickSettings } from "@/lib/quick-settings";
import {
  LEGACY_THEME_COOKIE,
  THEME_COOKIE,
  THEME_MIGRATION_COOKIE,
  parseDisplayTheme,
} from "@/lib/theme";

export const metadata = {
  title: "Display",
  description: "Color modes, including the Colorblind palette.",
};

export default async function DisplaySettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const cookieStore = await cookies();
  const theme = parseDisplayTheme(
    cookieStore.get(THEME_COOKIE)?.value ??
      cookieStore.get(LEGACY_THEME_COOKIE)?.value,
    { migratedV2: cookieStore.get(THEME_MIGRATION_COOKIE)?.value === "1" },
  );
  const quick = parseQuickSettings(user.quickSettingsJson);

  return (
    <SettingsChrome
      title="Display"
      showBack
      quickSetting={{ id: "display", checked: quick.display }}
    >
      <div className="tide-panel p-5">
        <DisplayThemeSettings currentTheme={theme} />
      </div>
    </SettingsChrome>
  );
}
