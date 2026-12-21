"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { endOfDenverDay } from "@/lib/promo-code";
import { createDiscountCode, deactivatePromoCode } from "@/lib/promo-codes";

export type AdminCodeResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export async function createAdminCodeAction(
  _prev: AdminCodeResult | null,
  formData: FormData,
): Promise<AdminCodeResult> {
  const user = await requireUser();
  if (!isPlatformAdmin(user)) {
    return { ok: false, error: "Only a site admin can create plan codes." };
  }
  const expiresRaw = String(formData.get("expiresOn") ?? "").trim();
  const expiresAt = expiresRaw ? endOfDenverDay(expiresRaw) : null;
  if (expiresRaw && !expiresAt) {
    return { ok: false, error: "Use a real end date." };
  }
  const created = await createDiscountCode({
    createdById: user.id,
    code: String(formData.get("code") ?? ""),
    discountPercent: Number(formData.get("discountPercent") ?? 0),
    maxRedemptions: Number(formData.get("maxUses") ?? 0),
    maxPerUser: Number(formData.get("maxPerUser") ?? 0),
    durationMonths: Number(formData.get("durationMonths") ?? 0),
    expiresAt,
    note: String(formData.get("note") ?? ""),
  });
  if (!created.ok) return created;
  revalidatePath("/app/admin/codes");
  return {
    ok: true,
    message: `Code ${created.code} is ready. It is shown in the list below.`,
  };
}

export async function deactivateAdminCodeAction(
  _prev: AdminCodeResult | null,
  formData: FormData,
): Promise<AdminCodeResult> {
  const user = await requireUser();
  if (!isPlatformAdmin(user)) {
    return { ok: false, error: "Only a site admin can turn codes off." };
  }
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "Missing code." };
  await deactivatePromoCode(id);
  revalidatePath("/app/admin/codes");
  return { ok: true, message: "That code can no longer be redeemed." };
}
