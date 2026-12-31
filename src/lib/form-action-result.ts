export function inlineFormResult<T extends { ok: boolean; error?: string }>(
  result: T | null | undefined,
): T | { ok: false; error: string } {
  if (!result) {
    return { ok: false, error: "Something went wrong. Try again." };
  }
  return result;
}

export function formActionFailed(
  result: { ok: boolean; error?: string } | null | undefined,
) {
  return !result || !result.ok;
}

export function formActionError(
  result: { ok: boolean; error?: string } | null | undefined,
  fallback: string,
) {
  if (!result) return fallback;
  if (!result.ok) return result.error ?? fallback;
  return null;
}

export function inlineFormSignals(opts: {
  result: { ok: boolean; error?: string } | null | undefined;
  successMessage?: string;
  refreshThrew?: boolean;
}) {
  const result = inlineFormResult(opts.result);
  if (!result.ok) {
    return {
      ok: false as const,
      error: result.error ?? "Something went wrong. Try again.",
      toast: null as string | null,
      saved: false,
      locked: false,
    };
  }
  if (opts.refreshThrew) {
    return {
      ok: true as const,
      error: null as string | null,
      toast: opts.successMessage ?? null,
      saved: false,
      locked: false,
      note: opts.successMessage ? null : "Saved. Reload if the page does not update.",
    };
  }
  return {
    ok: true as const,
    error: null as string | null,
    toast: opts.successMessage ?? null,
    saved: !opts.successMessage,
    locked: false,
  };
}
