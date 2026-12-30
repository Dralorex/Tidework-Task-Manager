/**
 * What the server will store and later send to. The endpoint comes from the
 * client and the server posts to it, so only known push services are allowed.
 */
const PUSH_HOSTS = new Set([
  "fcm.googleapis.com", // Chrome, Samsung Internet, Edge on Android, Brave, Opera
  "android.googleapis.com",
  "jmt17.google.com",
]);
const PUSH_HOST_SUFFIXES = [
  ".push.services.mozilla.com", // Firefox
  ".push.apple.com", // Safari and iPhone Home Screen apps
  ".notify.windows.com", // Edge on Windows
];

export const MAX_PUSH_DEVICES = 20;

export function isPushServiceUrl(endpoint: string): boolean {
  if (endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    return false;
  }
  return (
    PUSH_HOSTS.has(url.hostname) ||
    PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))
  );
}

function decodedKey(value: string): Buffer | null {
  return /^[A-Za-z0-9_-]+={0,2}$/.test(value) ? Buffer.from(value, "base64url") : null;
}

/** A browser's keys: an uncompressed P-256 point and a 16-byte secret. */
export function validPushKeys(p256dh: string, auth: string): boolean {
  const point = decodedKey(p256dh);
  const secret = decodedKey(auth);
  return point?.length === 65 && point[0] === 4 && secret?.length === 16;
}
