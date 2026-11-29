export const QUICK_SETTING_IDS = [
  "profileInfo",
  "accounts",
  "phone",
  "interface",
  "display",
] as const;

export type QuickSettingId = (typeof QUICK_SETTING_IDS)[number];

export type QuickSettings = Record<QuickSettingId, boolean>;

export const QUICK_SETTING_LINKS: {
  id: QuickSettingId;
  label: string;
  href: string;
}[] = [
  { id: "profileInfo", label: "Profile Info", href: "/app/profile" },
  { id: "accounts", label: "Accounts", href: "/app/accounts" },
  { id: "phone", label: "Phone Notification", href: "/app/settings/phone" },
  { id: "interface", label: "Interface", href: "/app/settings/interface" },
  { id: "display", label: "Display", href: "/app/settings/display" },
];

const DEFAULTS: QuickSettings = {
  profileInfo: true,
  accounts: true,
  phone: false,
  interface: false,
  display: false,
};

export function parseQuickSettings(raw: string | null | undefined): QuickSettings {
  const next = { ...DEFAULTS };
  if (!raw) return next;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<QuickSettingId, unknown>>;
    for (const id of QUICK_SETTING_IDS) {
      if (typeof parsed[id] === "boolean") next[id] = parsed[id];
    }
  } catch {
    return next;
  }
  return next;
}

export function isSettingsArea(pathname: string) {
  return (
    pathname === "/app/settings" ||
    pathname.startsWith("/app/settings/") ||
    pathname === "/app/profile" ||
    pathname.startsWith("/app/profile/") ||
    pathname === "/app/accounts" ||
    pathname.startsWith("/app/accounts/")
  );
}

export const SETTINGS_RETURN_KEY = "rowgon-settings-return";
