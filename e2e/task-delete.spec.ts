import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";

type Fixture = {
  cookieName: string;
  cookieValue: string;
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

function seedFixture(): Fixture {
  const raw = execFileSync("npx", ["tsx", "e2e/fixtures/seed-task-delete.ts"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
  return JSON.parse(raw) as Fixture;
}

test.describe("task delete", () => {
  test("creates a task, deletes it, and it stays gone after reload", async ({
    page,
    context,
  }) => {
    test.skip(!databaseConfigured(), "Needs a database URL to create a task.");

    const fixture = seedFixture();
    await context.addCookies([
      {
        name: fixture.cookieName,
        value: fixture.cookieValue,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);

    const taskName = `Delete me ${Date.now()}`;
    const folderUrl = `/app/w/${fixture.workspaceId}?folder=${fixture.folderId}`;
    await page.goto(folderUrl);

    await page.getByRole("button", { name: "Add Task" }).click();
    await page.getByPlaceholder("Task Name").fill(taskName);
    await page.getByLabel("Priority Level").selectOption("MEDIUM");
    await page.getByRole("button", { name: "Add Task" }).last().click();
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
  });
});
