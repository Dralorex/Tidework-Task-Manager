"use client";

import { useEffect, useState } from "react";

export function UserAvatar({
  userId,
  label,
  shape = "circle",
  status = "none",
  version = "0",
  size = 40,
  className = "",
}: {
  userId: string;
  label: string;
  shape?: string | null;
  status?: string | null;
  /** Changes when the stored photo changes so the browser loads the new one. */
  version?: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const rounded = shape === "rounded" ? "rounded-2xl" : "rounded-full";
  const initial = (label.trim()[0] || "?").toUpperCase();
  const showImage = status === "approved" || status === "pending";

  useEffect(() => {
    setFailed(false);
  }, [userId, status, version]);

  if (!showImage || failed) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-[color:var(--tide-deep)]/12 font-semibold text-[color:var(--tide-deep)] ${rounded} ${className}`}
        style={{
          width: size,
          height: size,
          fontSize: Math.max(11, size * 0.4),
        }}
        aria-hidden
      >
        {initial}
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by our avatar route
    <img
      src={`/api/avatar/${userId}?v=${encodeURIComponent(version || "0")}`}
      alt=""
      width={size}
      height={size}
      className={`shrink-0 object-cover ${rounded} ${className}`}
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
    />
  );
}
