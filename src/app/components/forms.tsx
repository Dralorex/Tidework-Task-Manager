"use client";

import { useActionState, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/app/actions/auth";
import { showAppToast } from "@/app/components/app-toast";
import { enterAdvancesFocus } from "@/lib/form-keyboard";
import { inlineFormResult, inlineFormSignals } from "@/lib/form-action-result";
import { isNextRedirectError } from "@/lib/next-redirect";

export type { ActionResult };

type FormAction = (
  prev: ActionResult | null,
  formData: FormData,
) => Promise<ActionResult | null>;

function SubmitButton({
  label,
  className,
}: {
  label: string;
  className: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={`${className} disabled:opacity-60`}>
      {pending ? "Working…" : label}
    </button>
  );
}

export function AuthForm({
  action,
  submitLabel,
  children,
  extras,
}: {
  action: FormAction;
  submitLabel: string;
  children: React.ReactNode;
  extras?: React.ReactNode;
}) {
  const [state, formAction] = useActionState(action, null);

  return (
    <form className="flex w-full flex-col gap-4" action={formAction}>
      {children}
      {state && !state.ok ? (
        <p className="rounded-lg bg-[#E85D4C]/12 px-3 py-2 text-sm text-[#9b2f22]">
          {state.error}
        </p>
      ) : null}
      {state && state.ok && state.resetUrl ? (
        <p className="rounded-lg bg-[#3DBEAB]/15 px-3 py-2 text-sm text-[#0A3D45]">
          Dev mode (no email provider configured). Reset link:{" "}
          <a href={state.resetUrl} className="font-semibold underline-offset-2 hover:underline">
            {state.resetUrl}
          </a>
        </p>
      ) : null}
      {state && state.ok && !state.resetUrl ? (
        <p className="rounded-lg bg-[#3DBEAB]/15 px-3 py-2 text-sm text-[#0A3D45]">
          If that account has an email, we sent a password reset link. Check your inbox.
        </p>
      ) : null}
      <SubmitButton label={submitLabel} className="tide-btn-primary" />
      {extras}
    </form>
  );
}

export function InlineActionForm({
  action,
  submitLabel,
  children,
  className,
  successMessage,
  submitVariant = "secondary",
  submitClassName,
  onSuccess,
}: {
  action: FormAction;
  submitLabel: string;
  children: React.ReactNode;
  className?: string;
  successMessage?: string;
  submitVariant?: "primary" | "secondary";
  submitClassName?: string;
  /** Called after a successful action result (e.g. reset local fields). */
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const submitLock = useRef(false);
  const [pending, setPending] = useState(false);
  const [locked, setLocked] = useState(false);
  const [state, setState] = useState<ActionResult | null>(null);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const submitBase =
    submitVariant === "primary"
      ? "tide-btn-primary text-sm"
      : "tide-btn-secondary text-sm";

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current || pending) return;
    submitLock.current = true;
    const form = event.currentTarget;
    const formData = new FormData(form);
    setPending(true);
    setState(null);
    setRefreshNote(null);
    let hold = false;
    try {
      let result = inlineFormResult(await action(null, formData));
      if (!result.ok && "needsConfirm" in result && result.needsConfirm) {
        if (!window.confirm(result.error)) {
          setState(null);
          return;
        }
        formData.set("confirmRestrict", result.confirmKey ?? "");
        result = inlineFormResult(await action(null, formData));
      }
      setState(result);
      if (!result.ok) {
        return;
      }
      const success = inlineFormSignals({ result, successMessage });
      if (success.toast) showAppToast(success.toast);
      try {
        onSuccess?.();
        router.refresh();
      } catch (refreshError) {
        const lockedSuccess = inlineFormSignals({
          result,
          successMessage,
          refreshThrew: true,
        });
        // The save happened. Stay locked so it cannot be sent twice.
        hold = true;
        setPending(false);
        setLocked(true);
        setState({ ok: true });
        setRefreshNote(lockedSuccess.note ?? "Saved. Reload if the page does not update.");
        if (isNextRedirectError(refreshError)) throw refreshError;
        console.error("Refresh after save failed.", refreshError);
        return;
      }
      submitLock.current = false;
      setPending(false);
      setLocked(false);
    } catch (error) {
      if (isNextRedirectError(error)) {
        hold = true;
        setLocked(true);
        throw error;
      }
      if (!hold) {
        const message = "Something went wrong. Try again.";
        setState({ ok: false, error: message });
      }
    } finally {
      if (!hold) {
        submitLock.current = false;
        setPending(false);
      }
    }
  }

  return (
    <form
      className={className ?? "flex flex-col gap-3"}
      onSubmit={onSubmit}
      onKeyDown={enterAdvancesFocus}
    >
      {children}
      {state && !state.ok ? (
        <p className="text-sm text-[#9b2f22]" role="alert">
          {state.error}
        </p>
      ) : null}
      {refreshNote ? (
        <p className="text-sm text-[#0A3D45]/75">{refreshNote}</p>
      ) : state && state.ok && !successMessage ? (
        <p className="text-sm text-[#0A3D45]/75">Saved.</p>
      ) : null}
      <button
        type="submit"
        disabled={pending || locked}
        className={`${submitBase} ${submitClassName ?? ""} disabled:opacity-60`.trim()}
      >
        {pending ? "Working…" : submitLabel}
      </button>
    </form>
  );
}
