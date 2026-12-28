import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  userId: string;
  extraUserId: string;
  workspaceId: string;
  roleName: string;
  alwaysFolder: string;
  openFolder: string;
  alwaysChildFolder: string;
  openChildFolder: string;
  unroledUsername: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

test.describe("roles matrix inheritance", () => {
  test("alwaysAccessible is a view floor; restrict confirm names losers and cancel leaves grants", async ({
    page,
    context,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );

    let fixture: Fixture | undefined;
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-folder-matrix.ts")) as Fixture;
      const auth = readFixtureAuth("folder-matrix");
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

      await page.goto(`/app/w/${fixture.workspaceId}`);
      await page.getByRole("button", { name: "Edit Workspace" }).click();
      await page.getByRole("button", { name: "Roles", exact: true }).first().click();
      await page.locator("#workspace-roles").getByRole("button").click();

      const view = page.getByRole("checkbox", {
        name: `${fixture.roleName} canView ${fixture.alwaysFolder}`,
        exact: true,
      });
      const claim = page.getByRole("checkbox", {
        name: `${fixture.roleName} canClaim ${fixture.alwaysFolder}`,
        exact: true,
      });
      const review = page.getByRole("checkbox", {
        name: `${fixture.roleName} canReview ${fixture.alwaysFolder}`,
        exact: true,
      });
      const admin = page.getByRole("checkbox", {
        name: `${fixture.roleName} canAdmin ${fixture.alwaysFolder}`,
        exact: true,
      });
      await expect(view).toBeChecked();
      await expect(view).toBeDisabled();
      await expect(claim).toBeChecked();
      await expect(review).not.toBeChecked();
      await expect(admin).not.toBeChecked();
      await expect(claim).toBeEnabled();
      await expect(review).toBeEnabled();
      await expect(admin).toBeEnabled();

      const childReview = page.getByRole("checkbox", {
        name: `${fixture.roleName} canReview ${fixture.alwaysChildFolder}`,
        exact: true,
      });
      await expect(childReview).toBeChecked();
      await expect(childReview).toBeEnabled();
      const openChildReview = page.getByRole("checkbox", {
        name: `${fixture.roleName} canReview ${fixture.openChildFolder}`,
        exact: true,
      });
      await expect(openChildReview).toBeChecked();
      await expect(openChildReview).toBeEnabled();

      const openView = page.getByRole("checkbox", {
        name: `${fixture.roleName} canView ${fixture.openFolder}`,
        exact: true,
      });
      page.once("dialog", async (dialog) => {
        expect(dialog.message()).toMatch(new RegExp(fixture!.unroledUsername));
        await dialog.dismiss();
      });
      await openView.click();
      await expect(openView).toBeChecked();
    } finally {
      if (fixture?.userId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      }
      if (fixture?.extraUserId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.extraUserId]);
      }
      clearFixtureAuth("folder-matrix");
    }
  });
});
