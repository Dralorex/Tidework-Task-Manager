import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  userId: string;
  workspaceId: string;
  folderId: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

test.describe("round 10 forms", () => {
  test("same-tick double submit creates one task", async ({ page, context }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-forms-round10.ts")) as Fixture;
      const auth = readFixtureAuth("forms-round10");
      await context.addCookies([
        {
          name: auth.cookieName,
          value: auth.cookieValue,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const taskName = `Once ${Date.now()}`;
      await page.goto(`/app/w/${fixture.workspaceId}?folder=${fixture.folderId}`);
      await page.getByRole("button", { name: "Add Task" }).click();
      await page.getByPlaceholder("Task name, or add a date like Friday 9am").fill(taskName);
      const add = page.getByRole("button", { name: "Add Task" }).last();
      await add.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect(page.getByRole("button", { name: "Working…" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Unclaimed 1" })).toBeVisible();
      expect(
        runTsx("e2e/fixtures/count-named-tasks.ts", [fixture.workspaceId, taskName]),
      ).toBe("1");
    } finally {
      if (fixture?.userId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      clearFixtureAuth("forms-round10");
    }
  });
});
