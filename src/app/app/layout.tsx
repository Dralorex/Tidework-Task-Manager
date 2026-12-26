import { after } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppNav } from "@/app/components/app-nav";
import { FloatingChatWidget } from "@/app/components/floating-chat-widget";
import { LiveRefresh } from "@/app/components/live-refresh";
import { RealtimeProvider } from "@/app/components/realtime-provider";
import { ClearChatOpenOutsideChat } from "@/app/components/clear-chat-open-outside-chat";
import { PushNavigateListener } from "@/app/components/push-navigate-listener";
import { WebPushPrompt } from "@/app/components/web-push-prompt";
import { isAblyConfigured } from "@/lib/ably-server";
import { getAccountRosterPublic } from "@/lib/account-roster";
import { getCurrentUser } from "@/lib/auth";
import { avatarCacheVersion } from "@/lib/avatar-version";
import { getNavBadgeCountsCached } from "@/lib/nav-badges";
import { syncUserNotificationsThrottled } from "@/lib/notification-sync";
import { personLabel } from "@/lib/utils";
import { parseQuickSettings } from "@/lib/quick-settings";
import { SettingsReturnMemory } from "@/app/components/settings-return-memory";
import { TimezoneSync } from "@/app/components/timezone-sync";
import { AppToastHost } from "@/app/components/app-toast";

export const metadata = {
  title: "App",
  robots: { index: false, follow: false },
};

export default async function AppSectionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // Don't block first paint; throttle so navs don't re-sync every request.
  after(() => {
    void syncUserNotificationsThrottled(user.id);
  });

  const [{ unreadCount, chatUnreadCount }, accounts] = await Promise.all([
    getNavBadgeCountsCached(user.id),
    getAccountRosterPublic(user.id),
  ]);

  const ablyEnabled = isAblyConfigured();

  return (
    <div className="tide-wave-bg app-shell min-h-screen">
      {!ablyEnabled ? <LiveRefresh intervalMs={45_000} /> : null}
      <RealtimeProvider
        userId={user.id}
        enabled={ablyEnabled}
        initialUnreadCount={unreadCount}
        initialChatUnreadCount={chatUnreadCount}
      >
        <Suspense fallback={null}>
          <SettingsReturnMemory />
        </Suspense>
        <AppNav
          displayLabel={personLabel(user)}
          avatarUserId={user.id}
          avatarShape={user.avatarShape}
          avatarStatus={user.avatarStatus}
          avatarVersion={avatarCacheVersion(user.avatarKey)}
          unreadCount={unreadCount}
          chatUnreadCount={chatUnreadCount}
          accounts={accounts}
          quickSettings={parseQuickSettings(user.quickSettingsJson)}
        />
        {children}
        <FloatingChatWidget chatUnreadCount={chatUnreadCount} />
        <ClearChatOpenOutsideChat />
        <PushNavigateListener />
        <WebPushPrompt />
        <TimezoneSync />
        <AppToastHost />
      </RealtimeProvider>
    </div>
  );
}
