/** A short name for a saved push device, from its user agent. */
export function pushDeviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Macintosh/.test(ua)
            ? "Mac or iPad"
            : /Linux/.test(ua)
              ? "Linux"
              : "Unknown device";
  const browser = /SamsungBrowser/.test(ua)
    ? "Samsung Internet"
    : /Edg/.test(ua)
      ? "Edge"
      : /Firefox|FxiOS/.test(ua)
        ? "Firefox"
        : /CriOS|Chrome/.test(ua)
          ? "Chrome"
          : /Safari/.test(ua)
            ? "Safari"
            : /iPhone|iPad/.test(ua)
              ? "Home Screen app"
              : "browser";
  return `${system} · ${browser}`;
}
