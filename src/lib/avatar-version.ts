/** Changes whenever a new profile photo is stored, so browsers do not keep the old one. */
export function avatarCacheVersion(key: string | null | undefined): string {
  if (!key) return "0";
  const file = key.split("/").pop() ?? "";
  return file.replace(/\.png$/i, "") || "0";
}
