import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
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
  hiddenRoleId: string;
  hiddenRoleName: string;
  legacyTitle: string;
  legacyBody: string;
  openFolderId: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

async function visit(page: Page, url: string) {
  let navigationStatus: number | undefined;
  const onResponse = (response: {
    request: () => { isNavigationRequest: () => boolean };
    status: () => number;
  }) => {
    if (response.request().isNavigationRequest()) {
      navigationStatus = response.status();
    }
  };
  page.on("response", onResponse);
  try {
    const response = await page.goto(url, { waitUntil: "load" });
    const status = response?.status() ?? navigationStatus;
    const body =
      (await response?.text().catch(() => null)) ?? (await page.content());
    return { status, url: page.url(), body };
  } finally {
    page.off("response", onResponse);
  }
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
      expect(memberHtml).not.toContain(fixture.hiddenRoleName);
      expect(memberHtml).not.toContain(fixture.hiddenRoleId);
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
      await expect(ownerPage.getByRole("main").getByText(/2 completed tasks/).first()).toBeVisible();

      const editorPage = await editorContext.newPage();
      const editorHome = await editorPage.goto(`/app/w/${fixture.workspaceId}`);
      const editorHtml = (await editorHome?.text()) ?? "";
      expect(editorHtml).not.toContain(fixture.hiddenFolderName);
      expect(editorHtml).not.toContain(fixture.hiddenFolderId);
      expect(editorHtml).not.toContain(fixture.hiddenRoleName);
      expect(editorHtml).not.toContain(fixture.hiddenRoleId);
      await editorPage.goto(`/app/w/${fixture.workspaceId}/completed/delete`);
      await expect(editorPage.getByRole("main").getByText(/1 completed tasks/).first()).toBeVisible();
      await expect(editorPage.getByText(fixture.hiddenFolderName)).toHaveCount(0);
      const hiddenVisit = await visit(
        editorPage,
        `/app/w/${fixture.workspaceId}?folder=${fixture.hiddenFolderId}`,
      );
      const hiddenUrl = hiddenVisit.url;
      const hiddenBody = hiddenVisit.body;
      const missingVisit = await visit(
        editorPage,
        `/app/w/${fixture.workspaceId}?folder=missing-folder-id`,
      );
      const missingUrl = missingVisit.url;
      const missingBody = missingVisit.body;
      expect(hiddenVisit.status).toEqual(expect.any(Number));
      expect(missingVisit.status).toEqual(expect.any(Number));
      expect(hiddenVisit.status).toBe(missingVisit.status);
      expect(hiddenUrl.replace(fixture.hiddenFolderId, "FOLDER")).toBe(
        missingUrl.replace("missing-folder-id", "FOLDER"),
      );
      expect(hiddenBody).not.toContain(fixture.hiddenFolderName);
      expect(hiddenBody).not.toContain(fixture.hiddenRoleName);
      expect(hiddenBody).not.toContain(fixture.hiddenRoleId);
      expect(missingBody).not.toContain(fixture.hiddenFolderName);
      expect(missingBody).not.toContain(fixture.hiddenRoleName);
      expect(hiddenBody.includes("not found") || hiddenBody.includes("Not Found")).toBe(
        missingBody.includes("not found") || missingBody.includes("Not Found"),
      );
      try {
        await editorPage.goto("/app/notifications", { waitUntil: "load" });
      } catch {
        await editorPage.goto("/app/notifications", { waitUntil: "domcontentloaded" });
      }
      await expect(editorPage.getByText("Task update").first()).toBeVisible();
      await expect(
        editorPage.getByText("This task is no longer available.").first(),
      ).toBeVisible();
      const notesHtml = await editorPage.content();
      expect(notesHtml).not.toContain(fixture.legacyTitle);
      expect(notesHtml).not.toContain(fixture.legacyBody);
      expect(notesHtml).not.toContain(`${fixture.legacyTitle}-null`);
      expect(notesHtml).not.toContain(`${fixture.legacyBody}-null`);
      await expect(editorPage.getByText(fixture.legacyTitle)).toHaveCount(0);
      await expect(editorPage.getByText(fixture.legacyBody)).toHaveCount(0);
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
