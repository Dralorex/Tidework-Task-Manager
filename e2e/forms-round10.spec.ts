import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  userId: string;
  inviteeId: string;
  inviteeUsername: string;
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
    test.setTimeout(90_000);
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

      await page.getByRole("button", { name: "Edit Workspace" }).click();
      const foldersTab = page.getByRole("button", { name: "Add Folders" }).first();
      if ((await foldersTab.getAttribute("aria-pressed")) !== "true") {
        await foldersTab.click();
      }
      const foldersSection = page.locator("#workspace-folders > button");
      if ((await foldersSection.getAttribute("aria-expanded")) !== "true") {
        await foldersSection.click();
      }
      const folderA = `Folder A ${Date.now()}`;
      await page.getByPlaceholder("Folder Name").fill(folderA);
      await page.getByRole("button", { name: "Add folder", exact: true }).click();
      await expect(page.getByRole("link", { name: new RegExp(folderA) })).toBeVisible();
      await expect(page.getByRole("button", { name: "Add folder", exact: true })).toBeEnabled();
      const folderB = `Folder B ${Date.now()}`;
      await page.getByPlaceholder("Folder Name").fill(folderB);
      await page.getByRole("button", { name: "Add folder", exact: true }).click();
      await expect(page.getByRole("link", { name: new RegExp(folderB) })).toBeVisible();
      await expect(page.getByRole("button", { name: "Add folder", exact: true })).toBeEnabled();
      expect(
        runTsx("e2e/fixtures/count-named-folders.ts", [fixture.workspaceId, folderA]),
      ).toBe("1");
      expect(
        runTsx("e2e/fixtures/count-named-folders.ts", [fixture.workspaceId, folderB]),
      ).toBe("1");

      const folderOnce = `Folder Once ${Date.now()}`;
      await page.getByPlaceholder("Folder Name").fill(folderOnce);
      const addFolder = page.getByRole("button", { name: "Add folder", exact: true });
      await addFolder.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect(page.getByRole("link", { name: new RegExp(folderOnce) })).toBeVisible();
      expect(
        runTsx("e2e/fixtures/count-named-folders.ts", [
          fixture.workspaceId,
          folderOnce,
        ]),
      ).toBe("1");

      await page.getByRole("button", { name: "Invite", exact: true }).click();
      const inviteSection = page.locator("button[aria-expanded]").filter({ hasText: /^Invite/ });
      if ((await inviteSection.getAttribute("aria-expanded")) !== "true") {
        await inviteSection.click();
      }
      await page.getByPlaceholder("Friend username or email").fill(fixture.inviteeUsername);
      await page.getByRole("button", { name: "Send invite" }).click();
      await expect(page.getByRole("button", { name: "Send invite" })).toBeEnabled();
      await page.getByPlaceholder("Friend username or email").fill(fixture.inviteeUsername);
      await page.getByRole("button", { name: "Send invite" }).click();
      expect(
        runTsx("e2e/fixtures/count-pending-invites.ts", [
          fixture.workspaceId,
          fixture.inviteeUsername,
        ]),
      ).toBe("1");

      await page.goto("/app/chat");
      const groupSection = page
        .getByRole("button", { name: "New workspace group (Admin+)" })
        .first();
      if ((await groupSection.getAttribute("aria-expanded")) !== "true") {
        await groupSection.click();
      }
      const groupName = `Group Once ${Date.now()}`;
      await page.getByPlaceholder("Group name").fill(groupName);
      const createGroup = page.getByRole("button", { name: "Create workspace group" });
      await createGroup.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect(page.getByText(groupName)).toBeVisible();
      expect(
        runTsx("e2e/fixtures/count-named-groups.ts", [fixture.workspaceId, groupName]),
      ).toBe("1");
    } finally {
      if (fixture?.userId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      if (fixture?.inviteeId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.inviteeId]);
      clearFixtureAuth("forms-round10");
    }
  });
});
