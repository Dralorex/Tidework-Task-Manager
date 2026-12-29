import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  canSeedTestDatabase,
  e2eDatabaseDecision,
} from "../../e2e/fixtures/guard";

const FLAG_ON = true;
const FLAG_OFF = false;

const SEED_FILES = [
  "e2e/fixtures/seed-task-delete.ts",
  "e2e/fixtures/seed-push-member.ts",
  "e2e/fixtures/seed-calendar.ts",
  "e2e/fixtures/seed-calendar-series.ts",
  "e2e/fixtures/read-event-date.ts",
  "e2e/fixtures/delete-personal-event.ts",
  "e2e/fixtures/cleanup-user.ts",
];

function read(path: string) {
  return readFileSync(path, "utf8");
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

  it("covers every seed file with the guard, random passwords, and failure cleanup", () => {
    for (const file of SEED_FILES) {
      const src = read(file);
      assert.match(src, /assertSafeE2eDatabase/);
      assert.match(src, /finally/);
      if (file.includes("seed-")) {
        assert.match(src, /randomFixturePassword/);
        assert.doesNotMatch(src, /password123/);
        const stdout = src.slice(src.indexOf("process.stdout.write"));
        assert.doesNotMatch(stdout, /cookieValue/);
        assert.doesNotMatch(stdout, /token/);
        assert.match(src, /writeFixtureAuth/);
        assert.match(src, /if \(!seeded && userId\)/);
      }
    }
  });
});
