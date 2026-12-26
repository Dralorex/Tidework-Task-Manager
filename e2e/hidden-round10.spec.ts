import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  ownerId: string;
  memberId: string;
  editorId: string;
  workspaceId: string;
  hiddenFolderId: string;
  hiddenFolderName: string;
  openFolderId: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

test.describe("hidden folder payload", () => {
  test("member payload omits hidden folders; admin still sees them; completed-delete stays scoped", async ({
    browser,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    const memberContext = await browser.newContext();
    const ownerContext = await browser.newContext();
    const editorContext = await browser.newContext();
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-hidden-round10.ts")) as Fixture;
      const memberAuth = readFixtureAuth("hidden-round10-member");
      const ownerAuth = readFixtureAuth("hidden-round10-owner");
      const editorAuth = readFixtureAuth("hidden-round10-editor");
      await memberContext.addCookies([
        {
          name: memberAuth.cookieName,
          value: memberAuth.cookieValue,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await editorContext.addCookies([
        {
          name: editorAuth.cookieName,
          value: editorAuth.cookieValue,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await ownerContext.addCookies([
        {
          name: ownerAuth.cookieName,
          value: ownerAuth.cookieValue,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);

      const memberPage = await memberContext.newPage();
      const memberResponse = await memberPage.goto(`/app/w/${fixture.workspaceId}`);
      const memberHtml = (await memberResponse?.text()) ?? "";
      expect(memberHtml).not.toContain(fixture.hiddenFolderName);
      expect(memberHtml).not.toContain(fixture.hiddenFolderId);
      await expect(memberPage.getByText(fixture.hiddenFolderName)).toHaveCount(0);

      await memberPage.goto(`/app/w/${fixture.workspaceId}/completed/delete`);
      await expect(memberPage.getByText("Only editors")).toHaveCount(0);
      await expect(memberPage).toHaveURL(new RegExp(`/app/w/${fixture.workspaceId}$`));

      const ownerPage = await ownerContext.newPage();
      await ownerPage.goto(`/app/w/${fixture.workspaceId}`);
      await ownerPage.getByRole("button", { name: "Edit Workspace" }).click();
      await ownerPage.getByRole("button", { name: "Roles", exact: true }).first().click();
      await expect(ownerPage.getByText(fixture.hiddenFolderName)).toBeVisible();

      await ownerPage.goto(`/app/w/${fixture.workspaceId}/completed/delete`);
      await expect(ownerPage.getByText(/2 completed tasks/)).toBeVisible();

      const editorPage = await editorContext.newPage();
      await editorPage.goto(`/app/w/${fixture.workspaceId}/completed/delete`);
      await expect(editorPage.getByText(/1 completed tasks/)).toBeVisible();
      await expect(editorPage.getByText(fixture.hiddenFolderName)).toHaveCount(0);
    } finally {
      await memberContext.close();
      await ownerContext.close();
      await editorContext.close();
      if (fixture?.ownerId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.ownerId]);
      if (fixture?.memberId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.memberId]);
      if (fixture?.editorId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.editorId]);
      clearFixtureAuth("hidden-round10-owner");
      clearFixtureAuth("hidden-round10-member");
      clearFixtureAuth("hidden-round10-editor");
    }
  });
});
