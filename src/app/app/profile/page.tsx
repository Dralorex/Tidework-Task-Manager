import Link from "next/link";
import { redirect } from "next/navigation";
import { BirthdaySettingsForm } from "@/app/components/birthday-settings-form";
import { DeleteAccountPanel } from "@/app/components/delete-account-panel";
import { ProfileSettingsForm } from "@/app/components/profile-settings-form";
import { SettingsChrome } from "@/app/components/settings-chrome";
import { getCurrentUser } from "@/lib/auth";
import { avatarCacheVersion } from "@/lib/avatar-version";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { parseQuickSettings } from "@/lib/quick-settings";
import { personLabel } from "@/lib/utils";

export const metadata = {
  title: "Profile",
  description: "Account profile and birthday.",
};

export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const quick = parseQuickSettings(user.quickSettingsJson);

  return (
    <SettingsChrome
      title="Profile Info"
      info="When photos are removed or changed, all data of old photos are fully removed from our database."
      showBack
      quickSetting={{ id: "profileInfo", checked: quick.profileInfo }}
    >
      <p className="text-sm text-[#0A3D45]/70">
        Shown as {personLabel(user)} across Rowgon. Nickname is preferred once
        set.
      </p>

      <div className="tide-panel mt-8 space-y-8 p-5">
        <ProfileSettingsForm
          userId={user.id}
          label={personLabel(user)}
          avatarShape={user.avatarShape}
          avatarStatus={user.avatarStatus}
          avatarVersion={avatarCacheVersion(user.avatarKey)}
          username={user.username}
          nickname={user.nickname ?? ""}
          email={user.email}
        />

        <div className="border-t border-[#0A3D45]/10 pt-6">
          <BirthdaySettingsForm
            birthday={user.birthday}
            shareBirthdayFriends={user.shareBirthdayFriends}
            shareBirthdayWorkspaces={user.shareBirthdayWorkspaces}
            askBeforeShareBirthday={user.askBeforeShareBirthday}
          />
        </div>
      </div>

      <p className="mt-4 text-sm">
        <Link href="/app/email-preferences" className="text-[#0A3D45]/70 underline underline-offset-2">
          Email preferences
        </Link>
      </p>

      {isPlatformAdmin(user) ? (
        <div className="mt-4 space-y-1 text-sm text-[#0A3D45]/70">
          <p className="font-semibold text-[#0A3D45]">Admin</p>
          <p>
            <Link href="/app/admin/codes" className="underline underline-offset-2">
              Plan codes
            </Link>
          </p>
          <p>
            <Link
              href="/app/moderation/avatars"
              className="underline underline-offset-2"
            >
              Review pending avatars
            </Link>
          </p>
        </div>
      ) : null}

      <div className="mt-8">
        <DeleteAccountPanel />
      </div>
    </SettingsChrome>
  );
}
