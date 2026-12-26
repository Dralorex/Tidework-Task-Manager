import "server-only";
import { isPlatformAdmin } from "@/lib/platform-admin";

/** Only a site admin may see or change the server push key pair. */
export function canManageWebPushKeys(user: {
  username: string;
  platformRole?: string | null;
}): boolean {
  return isPlatformAdmin(user);
}

export function pushKeyWriteDenied(user: {
  username: string;
  platformRole?: string | null;
} | null): { status: 401 | 403; error: string } | null {
  if (!user) return { status: 401, error: "Sign in required." };
  if (!canManageWebPushKeys(user)) {
    return { status: 403, error: "Only a site admin can change push keys." };
  }
  return null;
}
