"use client";

import { useState, useTransition } from "react";
import { saveEmailPreferencesAction } from "@/app/actions/email-preferences";

export function EmailPreferencesForm({
  digest,
  renewals,
  billing,
  hasEmail,
}: {
  digest: boolean;
  renewals: boolean;
  billing: boolean;
  hasEmail: boolean;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(formData: FormData) {
    startTransition(async () => {
      const result = await saveEmailPreferencesAction(null, formData);
      setMessage(result.message ?? null);
    });
  }

  return (
    <form action={save} className="tide-panel space-y-4 p-5">
      <label className="flex items-start gap-3 text-sm text-[#0A3D45]">
        <input type="checkbox" name="digest" defaultChecked={digest} className="mt-1" />
        <span>
          Weekly digest
          <span className="block text-[#0A3D45]/60">
            Overdue, due soon, review, and claimed work.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm text-[#0A3D45]">
        <input type="checkbox" name="renewals" defaultChecked={renewals} className="mt-1" />
        <span>
          Plan renewals
          <span className="block text-[#0A3D45]/60">
            A note a few days before a plan renews, and another when it renews.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm text-[#0A3D45]">
        <input type="checkbox" name="billing" defaultChecked={billing} className="mt-1" />
        <span>
          Billing alerts
          <span className="block text-[#0A3D45]/60">
            Payment failed, and task storage full.
          </span>
        </span>
      </label>
      {!hasEmail ? (
        <p className="text-sm text-[#9b2f22]">Add an email on your profile before these can send.</p>
      ) : null}
      <button type="submit" className="tide-btn-primary text-sm" disabled={pending}>
        Save
      </button>
      {message ? <p className="text-sm text-[#0A3D45]">{message}</p> : null}
      <p className="text-xs text-[#0A3D45]/55">
        Sign-in, verification, and password emails always send.
      </p>
    </form>
  );
}
