import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { getDatabaseUrl } from "../../src/lib/db-url";

const AUTH_DIR = join(process.cwd(), "e2e", ".auth");

export function randomFixturePassword() {
  return randomBytes(18).toString("base64url");
}

export function assertSafeE2eDatabase() {
  const url = getDatabaseUrl();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("E2E fixtures need a valid database URL.");
  }
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const namedTest = /(^|[_-])test([_-]|$)/.test(dbName) || dbName.endsWith("test");
  const flagged =
    process.env.E2E_ALLOW_TEST_DB === "1" || process.env.NODE_ENV === "test";
  if (!local && !namedTest && !flagged) {
    throw new Error(
      "E2E seed fixtures refuse non-local, non-test databases. Use localhost or a database whose name includes test.",
    );
  }
  return url;
}

export function writeFixtureAuth(name: string, payload: Record<string, string>) {
  mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
  const path = join(AUTH_DIR, `${name}.json`);
  writeFileSync(path, JSON.stringify(payload), { mode: 0o600 });
  return path;
}

export function readFixtureAuth(name: string): Record<string, string> {
  const path = join(AUTH_DIR, `${name}.json`);
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
}

export function clearFixtureAuth(name: string) {
  const path = join(AUTH_DIR, `${name}.json`);
  if (existsSync(path)) unlinkSync(path);
}
