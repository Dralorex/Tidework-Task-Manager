import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("e2e seed fixtures", () => {
  it("refuses unsafe databases, randomizes passwords, and keeps session tokens off stdout", () => {
    const guard = read("e2e/fixtures/guard.ts");
    assert.match(guard, /assertSafeE2eDatabase/);
    assert.match(guard, /non-local, non-test/);

    for (const file of [
      "e2e/fixtures/seed-task-delete.ts",
      "e2e/fixtures/seed-push-member.ts",
      "e2e/fixtures/seed-calendar.ts",
    ]) {
      const src = read(file);
      assert.match(src, /assertSafeE2eDatabase/);
      assert.match(src, /randomFixturePassword/);
      assert.doesNotMatch(src, /password123/);
      const stdout = src.slice(src.indexOf("process.stdout.write"));
      assert.doesNotMatch(stdout, /cookieValue/);
      assert.doesNotMatch(stdout, /token/);
      assert.match(src, /writeFixtureAuth/);
    }
  });
});
