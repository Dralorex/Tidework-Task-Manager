"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * One info control. Each page passes its own text.
 * Hover (and keyboard focus) shows the hint. A tap pins it for touch.
 * The hint is portaled to the document so overflow and stacking on the
 * page cannot cover it.
 */
export function PageInfoTip({ text }: { text: string }) {
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const hideTimer = useRef<number | null>(null);
  const pointerKind = useRef<string>("mouse");
  const tipId = useId();
  const open = hover || pinned;

  useEffect(() => setMounted(true), []);

  useEffect(
    () => () => {
      if (hideTimer.current != null) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  function show() {
    if (hideTimer.current != null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setHover(true);
  }

  function hideSoon() {
    if (hideTimer.current != null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(false), 80);
  }

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }

    function place() {
      const button = buttonRef.current;
      const tip = tipRef.current;
      if (!button || !tip) return;
      const rect = button.getBoundingClientRect();
      const width = tip.offsetWidth || 288;
      const height = tip.offsetHeight || 0;
      const gap = 8;
      const left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - width - 8),
      );
      let top = rect.bottom + gap;
      if (
        top + height > window.innerHeight - 8 &&
        rect.top > height + gap
      ) {
        top = rect.top - height - gap;
      }
      setCoords({ top, left });
    }

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, text]);

  useEffect(() => {
    if (!pinned) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target)) return;
      if (tipRef.current?.contains(target)) return;
      setPinned(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPinned(false);
        setHover(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pinned]);

  return (
    <span className="inline-flex align-middle">
      <button
        ref={buttonRef}
        type="button"
        aria-label="More info"
        aria-expanded={open}
        aria-controls={open ? tipId : undefined}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-current/30 text-[11px] font-semibold leading-none text-current/70 transition hover:bg-current/10"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") hideSoon();
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show();
        }}
        onBlur={hideSoon}
        onPointerDown={(event) => {
          pointerKind.current = event.pointerType;
        }}
        onClick={() => {
          if (pointerKind.current === "mouse") return;
          setPinned((value) => !value);
        }}
      >
        i
      </button>
      {mounted && open
        ? createPortal(
            <span
              ref={tipRef}
              id={tipId}
              role="tooltip"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") show();
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") hideSoon();
              }}
              className="fixed z-[1000] w-72 max-w-[min(18rem,calc(100vw-1rem))] rounded-xl border border-[color:var(--tide-deep)]/15 bg-[color:var(--tide-foam)] p-3 text-left text-sm font-normal normal-case tracking-normal text-[color:var(--tide-ink)]/80 shadow-lg"
              style={{
                top: coords?.top ?? 0,
                left: coords?.left ?? 0,
                visibility: coords ? "visible" : "hidden",
              }}
            >
              {text}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
