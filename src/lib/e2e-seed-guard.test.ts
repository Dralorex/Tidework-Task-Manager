import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  e2eDatabaseDecision,
  readFixtureAuth,
} from "../../e2e/fixtures/guard";
import { prisma } from "./db";

const FLAG_ON = true;
const FLAG_OFF = false;

const FIXTURE_FILES = [
  "seed-task-delete",
  "seed-push-member",
  "seed-calendar",
  "seed-calendar-series",
  "seed-approval-dirty",
  "seed-folder-matrix",
  "seed-forms-round10",
  "seed-hidden-round10",
  "seed-feedback-round9",
  "read-event-date",
  "delete-personal-event",
  "cleanup-user",
];

const SEEDS = [
  { file: "seed-task-delete", auth: "task-delete", prefix: "e2e_del_" },
  { file: "seed-push-member", auth: "push-member", prefix: "e2e_push_" },
  { file: "seed-calendar", auth: "calendar", prefix: "e2e_" },
  { file: "seed-calendar-series", auth: "calendar-series", prefix: "e2e_ser_" },
  { file: "seed-approval-dirty", auth: "approval-dirty", prefix: "e2e_ap_" },
  { file: "seed-folder-matrix", auth: "folder-matrix", prefix: "e2e_mx_" },
  { file: "seed-forms-round10", auth: "forms-round10", prefix: "e2e_f" },
  { file: "seed-hidden-round10", auth: "hidden-round10-owner", prefix: "e2e_hid_" },
  { file: "seed-feedback-round9", auth: "feedback-round9", prefix: "e2e_fb_" },
];

const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";

function runFixture(file: string, env: Record<string, string>, record?: string) {
  return runScript(`e2e/fixtures/${file}.ts`, env, record);
}

function runScript(
  script: string,
  env: Record<string, string>,
  record?: string,
  args: string[] = ["unused-id"],
) {
  const preload = record
    ? ["--import", "./src/lib/test-support/record-bcrypt.mjs"]
    : [];
  if (env.DB_CLOSE_RECORD) {
    preload.push("--import", "./src/lib/test-support/record-db-close.mjs");
  }
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", ...preload, script, ...args],
      { env: { ...process.env, ...env, BCRYPT_RECORD: record ?? "" } },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

describe("e2e seed database guard", () => {
  it("requires both the allow flag and a local or test-looking URL", () => {
    const local = "postgresql://user:pass@localhost:5432/rowgon";
    const namedTest = "postgresql://user:pass@db.example.test:5432/rowgon_test";
    const production = "postgresql://user:pass@ep-cool.neon.tech/neondb";

    assert.equal(
      e2eDatabaseDecision({ url: local, allowFlag: FLAG_OFF, nodeEnv: "test" }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({ url: local, allowFlag: FLAG_ON, nodeEnv: "production" }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: namedTest,
        allowFlag: FLAG_ON,
        nodeEnv: "production",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: namedTest,
        allowFlag: FLAG_OFF,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: production,
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: production,
        allowFlag: FLAG_OFF,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "not-a-url",
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@ep-cool.neon.tech/rowgon_test",
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@db.example.com:5432/latest",
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon",
        allowFlag: FLAG_ON,
        nodeEnv: "production",
      }).ok,
      false,
    );
  });

  it("refuses a production host even with a test DB name, allows local test DB, and skips without the flag", () => {
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@ep-cool.neon.tech/rowgon_test",
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon_test",
        allowFlag: FLAG_ON,
        nodeEnv: "test",
      }).ok,
      true,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon_test",
        allowFlag: FLAG_OFF,
        nodeEnv: "test",
      }).ok,
      false,
    );
  });

  it("validates the Prisma URL, not a leftover DATABASE_URL, and skips without the flag", () => {
    const previous = {
      DATABASE_URL: process.env.DATABASE_URL,
      rowgon_storage_DATABASE_URL: process.env.rowgon_storage_DATABASE_URL,
      E2E_ALLOW_TEST_DB: process.env.E2E_ALLOW_TEST_DB,
    };
    try {
      process.env.DATABASE_URL =
        "postgresql://rowgon:rowgon@localhost:5432/rowgon_test";
      process.env.rowgon_storage_DATABASE_URL =
        "postgresql://user:pass@ep-cool.neon.tech/neondb";
      process.env.E2E_ALLOW_TEST_DB = "1";
      assert.equal(canSeedTestDatabase(), false);

      delete process.env.rowgon_storage_DATABASE_URL;
      process.env.E2E_ALLOW_TEST_DB = "1";
      assert.equal(canSeedTestDatabase(), true);

      delete process.env.E2E_ALLOW_TEST_DB;
      assert.equal(canSeedTestDatabase(), false);
    } finally {
      if (previous.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous.DATABASE_URL;
      if (previous.rowgon_storage_DATABASE_URL === undefined) {
        delete process.env.rowgon_storage_DATABASE_URL;
      } else {
        process.env.rowgon_storage_DATABASE_URL =
          previous.rowgon_storage_DATABASE_URL;
      }
      if (previous.E2E_ALLOW_TEST_DB === undefined) {
        delete process.env.E2E_ALLOW_TEST_DB;
      } else {
        process.env.E2E_ALLOW_TEST_DB = previous.E2E_ALLOW_TEST_DB;
      }
    }
  });

  it("makes every fixture script refuse a production host and a missing allow flag", async () => {
    for (const file of FIXTURE_FILES) {
      const production = await runFixture(file, {
        DATABASE_URL: "postgresql://user:pass@ep-cool.neon.tech/rowgon_test",
        E2E_ALLOW_TEST_DB: "1",
      });
      assert.notEqual(production.code, 0, file);
      assert.match(production.stderr, /refuse production-looking/, file);

      const noFlag = await runFixture(file, {
        DATABASE_URL: "postgresql://user:pass@localhost:5432/rowgon_test",
        E2E_ALLOW_TEST_DB: "",
      });
      assert.notEqual(noFlag.code, 0, file);
      assert.match(noFlag.stderr, /need E2E_ALLOW_TEST_DB=1/, file);
    }
  });
});

describe("e2e seed scripts against the test database", { skip: skipDb }, () => {
  const work = mkdtempSync(join(tmpdir(), "seed-guard-"));

  after(async () => {
    rmSync(work, { recursive: true, force: true });
    await prisma.$disconnect();
  });

  const userIds = async (prefix: string) =>
    (
      await prisma.user.findMany({
        where: { username: { startsWith: prefix } },
        select: { id: true },
      })
    ).map((user) => user.id);

  async function removeUsers(ids: string[]) {
    await prisma.workspace.deleteMany({ where: { ownerId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }

  const closes = (record: string) =>
    existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").length : 0;

  for (const file of ["read-event-date", "delete-personal-event", "cleanup-user"]) {
    it(`${file} closes its database connection on success and on failure`, async () => {
      for (const [label, extra, succeeds] of [
        ["ok", {}, true],
        ["broken", { DB_FAIL_QUERIES: "1" }, false],
      ] as const) {
        const record = join(work, `${file}-${label}`);
        const result = await runFixture(file, { ...extra, DB_CLOSE_RECORD: record });
        assert.equal(result.code === 0, succeeds, result.stderr);
        if (!succeeds) assert.match(result.stderr, /injected query failure/);
        assert.equal(closes(record), 1, `${file} ${label}`);
      }
    });
  }

  it("closes the demo seed's connection on success and on failure", async () => {
    const existed = await prisma.user.count({ where: { username: "rowgon_demo" } });
    try {
      for (const [label, extra, succeeds] of [
        ["ok", {}, true],
        ["broken", { DB_FAIL_QUERIES: "1" }, false],
      ] as const) {
        const record = join(work, `demo-${label}`);
        const result = await runScript("prisma/seed.ts", { ...extra, DB_CLOSE_RECORD: record });
        assert.equal(result.code === 0, succeeds, result.stderr);
        assert.equal(closes(record), 1, `prisma/seed.ts ${label}`);
      }
    } finally {
      if (!existed) await removeUsers(await userIds("rowgon_demo"));
    }
  });

  it("closes the promo cleanup's connection on success and when the delete fails", async () => {
    for (const [label, extra, succeeds] of [
      ["ok", {}, true],
      ["broken", { DB_FAIL_DELETES: "1" }, false],
    ] as const) {
      const record = join(work, `promo-${label}`);
      const result = await runScript(
        "e2e/fixtures/seed-feedback-round9.ts",
        { ...extra, DB_CLOSE_RECORD: record },
        undefined,
        ["cleanup-promo", "no-such-promo"],
      );
      assert.equal(result.code === 0, succeeds, result.stderr);
      assert.equal(closes(record), 1, label);
    }
  });

  for (const seed of SEEDS) {
    const authPath = join(process.cwd(), "e2e", ".auth", `${seed.auth}.json`);

    it(`${seed.file} hashes a fresh random password and keeps the token off stdout`, async () => {
      const passwords: string[] = [];
      for (const run of [1, 2]) {
        const record = join(work, `${seed.auth}-${run}`);
        const before = await userIds(seed.prefix);
        try {
          const result = await runFixture(
            seed.file,
            { DB_CLOSE_RECORD: `${record}-closed` },
            record,
          );
          assert.equal(result.code, 0, result.stderr);
          assert.equal(closes(`${record}-closed`), 1);
          const { cookieValue } = readFixtureAuth(seed.auth);
          assert.ok(cookieValue);
          assert.equal(result.stdout.includes(cookieValue), false);
          assert.doesNotMatch(result.stdout, /token|cookieValue/);
          const hashed = readFileSync(record, "utf8").trim();
          assert.ok(hashed.length >= 20);
          assert.notEqual(hashed, "password123");
          assert.equal(result.stdout.includes(hashed), false);
          passwords.push(hashed);
        } finally {
          await removeUsers((await userIds(seed.prefix)).filter((id) => !before.includes(id)));
          clearFixtureAuth(seed.auth);
        }
      }
      assert.notEqual(passwords[0], passwords[1]);
    });

    it(`${seed.file} removes its user when seeding fails partway`, async () => {
      const before = await userIds(seed.prefix);
      // A directory where the auth file belongs makes the write fail after the rows exist.
      mkdirSync(authPath, { recursive: true });
      try {
        const closed = join(work, `${seed.auth}-fail-closed`);
        const result = await runFixture(
          seed.file,
          { DB_CLOSE_RECORD: closed },
          join(work, `${seed.auth}-fail`),
        );
        assert.notEqual(result.code, 0);
        assert.equal(closes(closed), 1);
        assert.match(result.stderr, /EISDIR|EPERM/);
        assert.deepEqual((await userIds(seed.prefix)).sort(), before.sort());
      } finally {
        rmSync(authPath, { recursive: true, force: true });
      }
    });

    it(`${seed.file} still closes once when its own cleanup throws`, async () => {
      const before = await userIds(seed.prefix);
      mkdirSync(authPath, { recursive: true });
      try {
        const closed = join(work, `${seed.auth}-cleanup-closed`);
        const result = await runFixture(
          seed.file,
          { DB_CLOSE_RECORD: closed, DB_FAIL_DELETES: "1" },
          join(work, `${seed.auth}-cleanup`),
        );
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /injected delete failure/);
        assert.equal(closes(closed), 1);
      } finally {
        rmSync(authPath, { recursive: true, force: true });
        await removeUsers((await userIds(seed.prefix)).filter((id) => !before.includes(id)));
      }
    });
  }
});
