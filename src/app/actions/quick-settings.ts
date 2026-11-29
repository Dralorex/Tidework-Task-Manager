"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  parseQuickSettings,
  QUICK_SETTING_IDS,
  type QuickSettingId,
} from "@/lib/quick-settings";

export async function setQuickSettingAction(id: string, enabled: boolean) {
  try {
    if (!(QUICK_SETTING_IDS as readonly string[]).includes(id)) {
      return { ok: false as const, error: "Unknown setting." };
    }
    const user = await requireUser();
    const current = parseQuickSettings(user.quickSettingsJson);
    current[id as QuickSettingId] = enabled;
    await prisma.user.update({
      where: { id: user.id },
      data: { quickSettingsJson: JSON.stringify(current) },
    });
    revalidatePath("/app", "layout");
    revalidatePath("/app/settings");
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: "Couldn’t save that." };
  }
}
