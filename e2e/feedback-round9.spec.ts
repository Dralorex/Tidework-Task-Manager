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
  taskId: string;
  taskName: string;
  promoCode: string;
  promoCodeId: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

test.describe("round 9 feedback", () => {
  test.use({ timezoneId: "Pacific/Kiritimati" });

  test("group create stays single, billing shows one signal, month uses user timezone, send-back keeps the reason", async ({
    page,
    context,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    try {
      fixture = JSON.parse(runTsx("e2e/fixtures/seed-feedback-round9.ts")) as Fixture;
      const auth = readFixtureAuth("feedback-round9");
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

      const groupName = `Round9 ${Date.now()}`;
      await page.goto("/app/chat?tab=workspace-groups");
      await page.getByRole("button", { name: "New workspace group (Admin+)" }).click();
      await page.getByPlaceholder("Group name").fill(groupName);
      const create = page.getByRole("button", { name: "Create workspace group" });
      await create.click();
      await create.click({ force: true }).catch(() => undefined);
      await page.waitForURL(/\/app\/chat\?tab=workspace-groups&group=/);
      expect(runTsx("e2e/fixtures/count-groups.ts", [fixture.workspaceId, groupName])).toBe("1");

      await page.goto(`/app/w/${fixture.workspaceId}/billing`);
      await page.getByLabel("Code").first().fill("not-a-real-code");
      await page.getByRole("button", { name: "Redeem" }).first().click();
      await expect(page.getByRole("alert").filter({ hasText: /.+/ })).toHaveCount(1);
      await expect(page.getByRole("status")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
      await page.getByRole("button", { name: "Save" }).click();
      await expect(
        page.getByText("Free includes 5 people. Seats 6–10 are $2.50 each."),
      ).toBeVisible();
      await expect(page.getByRole("status")).toHaveCount(0);
      await expect(page.getByRole("alert").filter({ hasText: /.+/ })).toHaveCount(0);
      await context.route("**/*", async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({ status: 500, body: "forced billing apply failure" });
          return;
        }
        await route.continue();
      });
      await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByRole("alert").filter({ hasText: /.+/ })).toHaveCount(1);
      await expect(
        page.getByText("Free includes 5 people. Seats 6–10 are $2.50 each."),
      ).toHaveCount(0);
      await expect(page.getByRole("status")).toHaveCount(0);
      await context.unroute("**/*");

      await context.route("**/*", async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({ status: 500, body: "forced billing save failure" });
          return;
        }
        await route.continue();
      });
      await page.getByLabel("Country").fill("CA");
      await expect(page.getByText("Could not save the billing location. Try again.")).toBeVisible();
      await context.unroute("**/*");

      await page.getByLabel("Code").first().fill(fixture.promoCode);
      await page.getByRole("button", { name: "Redeem" }).first().click();
      await expect(page.getByText("Code Applied")).toBeVisible();
      await expect(page.getByRole("status")).toHaveCount(0);
      await expect(page.getByRole("alert").filter({ hasText: /.+/ })).toHaveCount(0);

      await page.goto("/app/calendar?view=month");
      const userMonth = new Intl.DateTimeFormat("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "Pacific/Pago_Pago",
      }).format(new Date());
      await expect(page.getByRole("heading", { name: userMonth })).toBeVisible();

      await page.goto(`/app/w/${fixture.workspaceId}`);
      await page.getByRole("button", { name: /Under Review/ }).click();
      await page.getByText(fixture.taskName).click();
      await page.getByRole("button", { name: "Send back" }).click();
      await page.getByPlaceholder("Missing details / needs revision / etc.").fill("needs another pass");
      await context.route("**/*", async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({ status: 500, body: "forced send-back failure" });
          return;
        }
        await route.continue();
      });
      await page.getByRole("button", { name: "Confirm send back" }).click();
      await expect(page.getByText("Could not send this task back. Try again.")).toBeVisible();
      await expect(page.getByPlaceholder("Missing details / needs revision / etc.")).toHaveValue(
        "needs another pass",
      );
    } finally {
      if (fixture?.userId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      if (fixture?.promoCodeId) {
        runTsx("e2e/fixtures/seed-feedback-round9.ts", ["cleanup-promo", fixture.promoCodeId]);
      }
      clearFixtureAuth("feedback-round9");
    }
  });
});
