"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";

export async function saveEmailPreferencesAction(
  _prev: { ok: boolean; message?: string; error?: string } | null,
  formData: FormData,
) {
  const user = await requireUser();
  await prisma.user.update({
    where: { id: user.id },
    data: {
      weeklyDigestEnabled: formData.get("digest") === "on",
      emailRenewals: formData.get("renewals") === "on",
      emailBillingAlerts: formData.get("billing") === "on",
    },
  });
  revalidatePath("/app/email-preferences");
  revalidatePath("/app/notifications");
  return { ok: true as const, message: "Email preferences saved." };
}
