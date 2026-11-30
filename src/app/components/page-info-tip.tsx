"use client";

import { useEffect, useId, useRef, useState } from "react";

/** One info control. Each page passes its own text. Opens on tap. */
export function PageInfoTip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex align-middle">
      <button
        type="button"
        aria-label="More info"
        aria-expanded={open}
        aria-controls={tipId}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-current/30 text-[11px] font-semibold leading-none text-current/70 transition hover:bg-current/10"
        onClick={() => setOpen((value) => !value)}
      >
        i
      </button>
      {open ? (
        <span
          id={tipId}
          role="tooltip"
          className="absolute left-0 top-7 z-30 w-72 max-w-[min(18rem,calc(100vw-2rem))] rounded-xl border border-[color:var(--tide-deep)]/15 bg-[color:var(--tide-foam)] p-3 text-left text-sm font-normal normal-case tracking-normal text-[color:var(--tide-ink)]/80 shadow-lg"
        >
          {text}
        </span>
      ) : null}
    </span>
  );
}
