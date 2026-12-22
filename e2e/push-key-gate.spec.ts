import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { clearFixtureAuth, readFixtureAuth } from "./fixtures/guard";

function runTsx(script: string, args: string[] = []) {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, E2E_ALLOW_TEST_DB: "1" },
  }).trim();
}

test.describe("push key repair gate", () => {
  test.skip(
    !process.env.DATABASE_URL && !process.env.rowgon_storage_DATABASE_URL,
    "Needs a database to sign in a normal user.",
  );

  test("a normal user cannot see the repair form or change keys", async ({
    page,
    context,
  }) => {
    const fixture = JSON.parse(runTsx("e2e/fixtures/seed-push-member.ts")) as {
      userId: string;
    };
    const auth = readFixtureAuth("push-member");
    try {
      await context.addCookies([
        {
          name: auth.cookieName,
          value: auth.cookieValue,
          url: "http://127.0.0.1:3000",
        },
      ]);

      await page.goto("/app/settings/phone");
      await expect(page.getByText("Repair push keys")).toHaveCount(0);
      await expect(page.getByLabel("Private key")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Rotate to a fresh pair" })).toHaveCount(0);

      const denied = await context.request.post("/api/push/vapid-repair", {
        data: { rotate: true },
      });
      expect(denied.status()).toBe(403);
      const body = (await denied.json()) as { ok?: boolean; error?: string; privateKey?: string };
      expect(body.ok).toBe(false);
      expect(body.privateKey).toBeUndefined();
      expect(body.error).toMatch(/site admin/i);
    } finally {
      runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      clearFixtureAuth("push-member");
    }
  });
});
