import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  userId: string;
  memberAId: string;
  memberBId: string;
  memberAUsername: string;
  memberBUsername: string;
  workspaceId: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

async function openApproval(page: import("@playwright/test").Page, workspaceId: string) {
  await page.goto(`/app/w/${workspaceId}`);
  await page.getByRole("button", { name: "Edit Workspace" }).click();
  await page.getByRole("button", { name: "Approval", exact: true }).click();
}

test.describe("approval dirty set", () => {
  test("toggle back does not overwrite another session, and a thrown save keeps edits", async ({
    browser,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );

    let fixture: Fixture | undefined;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-approval-dirty.ts")) as Fixture;
      const auth = readFixtureAuth("approval-dirty");
      for (const context of [contextA, contextB]) {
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
      }
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await openApproval(pageA, fixture.workspaceId);
      await openApproval(pageB, fixture.workspaceId);

      const boxA = pageA.getByRole("checkbox", { name: new RegExp(fixture.memberAUsername) });
      await boxA.check();
      await boxA.uncheck();
      const boxB = pageB.getByRole("checkbox", { name: new RegExp(fixture.memberAUsername) });
      await boxB.check();
      await pageB.getByRole("button", { name: "Save approval rules" }).click();
      await expect(pageB.getByText("Saved.")).toBeVisible();
      await expect(pageA.getByRole("button", { name: "Save approval rules" })).toBeDisabled();

      const afterToggleBack = runTsx("e2e/fixtures/read-approval-flag.ts", [
        fixture.workspaceId,
        fixture.memberAId,
      ]);
      expect(afterToggleBack).toBe("1");

      const memberBOnA = pageA.getByRole("checkbox", {
        name: new RegExp(fixture.memberBUsername),
      });
      await memberBOnA.check();
      await pageA.getByRole("button", { name: "Save approval rules" }).click();
      await expect(pageA.getByText("Saved.")).toBeVisible();
      expect(
        runTsx("e2e/fixtures/read-approval-flag.ts", [
          fixture.workspaceId,
          fixture.memberAId,
        ]),
      ).toBe("1");
      expect(
        runTsx("e2e/fixtures/read-approval-flag.ts", [
          fixture.workspaceId,
          fixture.memberBId,
        ]),
      ).toBe("1");

      await contextA.route("**/*", async (route) => {
        if (route.request().method() === "POST") {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await route.continue();
      });
      const memberBOnAMid = pageA.getByRole("checkbox", {
        name: new RegExp(fixture.memberBUsername),
      });
      await memberBOnAMid.uncheck();
      const saveA = pageA.getByRole("button", { name: "Save approval rules" }).click();
      const boxBMemberA = pageB.getByRole("checkbox", {
        name: new RegExp(fixture.memberAUsername),
      });
      await boxBMemberA.uncheck();
      await pageB.getByRole("button", { name: "Save approval rules" }).click();
      await expect(pageB.getByText("Saved.")).toBeVisible();
      await saveA;
      await expect(pageA.getByText("Saved.")).toBeVisible();
      await contextA.unroute("**/*");
      expect(
        runTsx("e2e/fixtures/read-approval-flag.ts", [
          fixture.workspaceId,
          fixture.memberAId,
        ]),
      ).toBe("0");
      expect(
        runTsx("e2e/fixtures/read-approval-flag.ts", [
          fixture.workspaceId,
          fixture.memberBId,
        ]),
      ).toBe("0");

      const memberBMidEdit = pageA.getByRole("checkbox", {
        name: new RegExp(fixture.memberBUsername),
      });
      await memberBMidEdit.check();
      runTsx("e2e/fixtures/approval-member-cycle.ts", [
        fixture.workspaceId,
        fixture.memberBId,
        "remove",
      ]);
      runTsx("e2e/fixtures/approval-member-cycle.ts", [
        fixture.workspaceId,
        fixture.memberBId,
        "rejoin",
      ]);
      await pageA.getByRole("button", { name: "Save approval rules" }).click();
      await expect(
        pageA.getByText("Those approval settings are out of date. Reload and try again."),
      ).toBeVisible();
      expect(
        runTsx("e2e/fixtures/read-approval-flag.ts", [
          fixture.workspaceId,
          fixture.memberBId,
        ]),
      ).toBe("0");
      await pageA.reload();
      await openApproval(pageA, fixture.workspaceId);

      await contextA.route("**/*", async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({ status: 500, body: "forced approval save failure" });
          return;
        }
        await route.continue();
      });
      const memberBAfterRejoin = pageA.getByRole("checkbox", {
        name: new RegExp(fixture.memberBUsername),
      });
      await memberBAfterRejoin.check();
      await pageA.getByRole("button", { name: "Save approval rules" }).click();
      await expect(pageA.getByText("Could not save approval rules. Try again.")).toBeVisible();
      await expect(memberBAfterRejoin).toBeChecked();
      await expect(pageA.getByText("Could not save approval rules. Try again.")).toHaveCount(1);
    } finally {
      await contextA.close();
      await contextB.close();
      if (fixture?.userId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      if (fixture?.memberAId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.memberAId]);
      if (fixture?.memberBId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.memberBId]);
      clearFixtureAuth("approval-dirty");
    }
  });
});
