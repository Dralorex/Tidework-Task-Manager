import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { getDatabaseUrl } from "../../src/lib/db-url";

const AUTH_DIR = join(process.cwd(), "e2e", ".auth");

const PRODUCTION_HOST =
  /(^|\.)neon\.tech$|(^|\.)neon\.build$|(^|\.)supabase\.co$|(^|\.)amazonaws\.com$|(^|\.)vercel-storage\.com$|(^|\.)railway\.app$|(^|\.)render\.com$|(^|\.)planetscale\.com$/i;

export function randomFixturePassword() {
  return randomBytes(18).toString("base64url");
}

export function randomSessionToken() {
  return randomBytes(24).toString("base64url");
}

/** The URL the Prisma singleton writes to, or null when none is configured. */
export function prismaTestDatabaseUrl(): string | null {
  try {
    return getDatabaseUrl();
  } catch {
    return null;
  }
}

export function canSeedTestDatabase(): boolean {
  const url = prismaTestDatabaseUrl();
  if (!url) return false;
  return e2eDatabaseDecision({
    url,
    allowFlag: process.env.E2E_ALLOW_TEST_DB === "1",
    nodeEnv: process.env.NODE_ENV,
  }).ok;
}

export function e2eDatabaseDecision(opts: {
  url: string;
  allowFlag: boolean;
  nodeEnv?: string;
}): { ok: true } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(opts.url);
  } catch {
    return { ok: false, reason: "E2E fixtures need a valid database URL." };
  }
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, "").split("?")[0].toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const namedTest = /(^|[_-])test([_-]|$)/.test(dbName);
  if (PRODUCTION_HOST.test(host)) {
    return {
      ok: false,
      reason: "E2E seed fixtures refuse production-looking database hosts.",
    };
  }
  const looksSafe = local || namedTest;
  if (opts.nodeEnv === "production") {
    return {
      ok: false,
      reason: "E2E seed fixtures refuse production mode.",
    };
  }
  if (!opts.allowFlag || !looksSafe) {
    return {
      ok: false,
      reason:
        "E2E seed fixtures need E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    };
  }
  return { ok: true };
}

export function assertSafeE2eDatabase() {
  const url = getDatabaseUrl();
  const decision = e2eDatabaseDecision({
    url,
    allowFlag: process.env.E2E_ALLOW_TEST_DB === "1",
    nodeEnv: process.env.NODE_ENV,
  });
  if (!decision.ok) throw new Error(decision.reason);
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
