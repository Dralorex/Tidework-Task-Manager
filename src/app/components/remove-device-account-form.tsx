"use client";

import { removeDeviceAccountAction } from "@/app/actions/accounts";
import type { ActionResult } from "@/app/actions/auth";
import { InlineActionForm } from "@/app/components/forms";
import { releaseDevicePush } from "@/lib/release-device-push";

async function remove(prev: ActionResult | null, formData: FormData) {
  await releaseDevicePush(String(formData.get("userId") ?? ""));
  return removeDeviceAccountAction(prev, formData);
}

export function RemoveDeviceAccountForm({ userId }: { userId: string }) {
  return (
    <InlineActionForm action={remove} submitLabel="Remove" className="flex">
      <input type="hidden" name="userId" value={userId} />
    </InlineActionForm>
  );
}
