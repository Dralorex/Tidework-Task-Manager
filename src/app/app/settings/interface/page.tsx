import { redirect } from "next/navigation";
import { InterfaceSettings } from "@/app/components/interface-settings";
import { SettingsChrome } from "@/app/components/settings-chrome";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parsePersonalInterfacePrefs } from "@/lib/interface-prefs";
import { parseQuickSettings } from "@/lib/quick-settings";

export const metadata = {
  title: "Interface",
  description: "Layout and onboarding preferences.",
};

export default async function InterfaceSettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const prefsRow = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: {
      interfacePrefsJson: true,
      showInterfaceTogglesInWorkspace: true,
    },
  });
  const quick = parseQuickSettings(user.quickSettingsJson);

  return (
    <SettingsChrome
      title="Interface"
      showBack
      quickSetting={{ id: "interface", checked: quick.interface }}
    >
      <div className="tide-panel p-5">
        <InterfaceSettings
          prefs={parsePersonalInterfacePrefs(prefsRow.interfacePrefsJson)}
          showTogglesInWorkspace={prefsRow.showInterfaceTogglesInWorkspace}
        />
      </div>
    </SettingsChrome>
  );
}
