import { redirect } from "next/navigation";
import { SettingsChrome } from "@/app/components/settings-chrome";
import { WebPushSettings } from "@/app/components/web-push-settings";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseQuickSettings } from "@/lib/quick-settings";
import { canManageWebPushKeys } from "@/lib/web-push-admin";
import {
  getWebPushOverrideInfo,
  getWebPushVapidStatus,
} from "@/lib/web-push-server";

export const metadata = {
  title: "Phone notifications",
  description: "Web push settings for this device.",
};

export default async function PhoneNotificationPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const canRepairKeys = canManageWebPushKeys(user);
  const [pushSubCount, vapid, override] = await Promise.all([
    prisma.webPushSubscription.count({ where: { userId: user.id } }),
    getWebPushVapidStatus(),
    canRepairKeys ? getWebPushOverrideInfo() : null,
  ]);
  const quick = parseQuickSettings(user.quickSettingsJson);

  return (
    <SettingsChrome
      title="Phone Notification"
      showBack
      quickSetting={{ id: "phone", checked: quick.phone }}
    >
      <div className="tide-panel p-5">
        <WebPushSettings
          initialServerSubscriptionCount={pushSubCount}
          initialConfigured={vapid.configured}
          initialPairValid={vapid.pairValid}
          initialPublicKey={canRepairKeys ? (vapid.publicKey ?? "") : ""}
          initialSource={vapid.source}
          canRepairKeys={canRepairKeys}
          initialOverride={override}
        />
      </div>
    </SettingsChrome>
  );
}
