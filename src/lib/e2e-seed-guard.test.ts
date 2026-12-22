import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { e2eDatabaseDecision } from "../../e2e/fixtures/guard";

const SEED_FILES = [
  "e2e/fixtures/seed-task-delete.ts",
  "e2e/fixtures/seed-push-member.ts",
  "e2e/fixtures/seed-calendar.ts",
  "e2e/fixtures/read-event-date.ts",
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
      e2eDatabaseDecision({ url: local, allowFlag: false, nodeEnv: "test" }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({ url: local, allowFlag: true, nodeEnv: "production" }).ok,
      true,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: namedTest,
        allowFlag: true,
        nodeEnv: "production",
      }).ok,
      true,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: namedTest,
        allowFlag: false,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: production,
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: production,
        allowFlag: false,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "not-a-url",
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@ep-cool.neon.tech/rowgon_test",
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@db.example.com:5432/latest",
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon",
        allowFlag: true,
        nodeEnv: "production",
      }).ok,
      true,
    );
  });

  it("refuses a production host even with a test DB name, allows local test DB, and skips without the flag", () => {
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@ep-cool.neon.tech/rowgon_test",
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      false,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon_test",
        allowFlag: true,
        nodeEnv: "test",
      }).ok,
      true,
    );
    assert.equal(
      e2eDatabaseDecision({
        url: "postgresql://user:pass@localhost:5432/rowgon_test",
        allowFlag: false,
        nodeEnv: "test",
      }).ok,
      false,
    );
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
