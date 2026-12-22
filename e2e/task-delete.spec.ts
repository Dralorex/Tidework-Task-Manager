import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { clearFixtureAuth, readFixtureAuth } from "./fixtures/guard";

type Fixture = {
  userId: string;
  workspaceId: string;
  folderId: string;
};

function databaseConfigured() {
  return Boolean(
    process.env.rowgon_storage_DATABASE_URL ||
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL,
  );
}

function runTsx(script: string, args: string[] = []) {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

test.describe("task delete", () => {
  test("creates a task, deletes it, and it stays gone after reload", async ({
    page,
    context,
  }) => {
    test.skip(!databaseConfigured(), "Needs a database URL to create a task.");

    let fixture: Fixture | undefined;
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-task-delete.ts")) as Fixture;
      const auth = readFixtureAuth("task-delete");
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

      const taskName = `Delete me ${Date.now()}`;
      const folderUrl = `/app/w/${fixture!.workspaceId}?folder=${fixture!.folderId}`;
      await page.goto(folderUrl);

      await page.getByRole("button", { name: "Add Task" }).click();
      await page.getByPlaceholder("Task Name").fill(taskName);
      await page.getByLabel("Priority Level").selectOption("MEDIUM");
      await page.getByRole("button", { name: "Add Task" }).last().click();
      const unclaimed = page.getByRole("button", { name: /Unclaimed/ });
      if ((await unclaimed.getAttribute("aria-expanded")) !== "true") {
        await unclaimed.click();
      }
      await expect(page.getByText(taskName, { exact: true })).toBeVisible();

      const row = page.locator(`[data-task-name="${taskName}"]`);
      await row.getByRole("button", { name: "Task options" }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await expect(page.getByText(`Delete task “${taskName}”?`)).toBeVisible();
      await page.getByRole("button", { name: "Delete", exact: true }).click();

      await expect(page.getByText(taskName, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();

      await page.reload();
      await expect(page.getByText(taskName, { exact: true })).toHaveCount(0);
    } finally {
      if (fixture?.userId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      }
      clearFixtureAuth("task-delete");
    }
  });
});
