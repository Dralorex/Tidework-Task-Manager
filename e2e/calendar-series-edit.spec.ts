import { execFileSync } from "node:child_process";
import { addDays, format } from "date-fns";
import { expect, test, type Page } from "@playwright/test";
import {
  canSeedTestDatabase,
  clearFixtureAuth,
  readFixtureAuth,
} from "./fixtures/guard";

type Fixture = {
  userId: string;
  recordId: string;
  eventId: string;
  originDay: string;
  occurrenceDay: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

function seedFixture(): Fixture {
  return JSON.parse(runTsx("e2e/fixtures/seed-calendar-series.ts")) as Fixture;
}

function readSavedDay(recordId: string): string | null {
  const raw = runTsx("e2e/fixtures/read-event-date.ts", [recordId]);
  return (JSON.parse(raw) as { day: string | null }).day;
}

async function dragOccurrence(
  page: Page,
  fixture: Fixture,
  fromDay: string,
  toDay: string,
) {
  await page.evaluate(
    ({ eventId, fromDay: sourceDay, toDay: dest }) => {
      const visible = (selector: string) =>
        [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }) ?? null;
      const src = visible(
        `[data-day="${sourceDay}"] [data-event-id^="${eventId}"]`,
      );
      const dst = visible(`[data-day="${dest}"]`);
      const occurrenceId = src?.getAttribute("data-event-id");
      if (!src || !dst || !occurrenceId) {
        throw new Error(`Missing drag nodes: src=${!!src} dst=${!!dst}`);
      }
      const dt = new DataTransfer();
      dt.setData("text/calendar-event", occurrenceId);
      src.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        }),
      );
      dst.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        }),
      );
    },
    { eventId: `personal:${fixture.recordId}`, fromDay, toDay },
  );
}

async function saveOccurrenceUnchanged(page: Page, fixture: Fixture) {
  await page.getByText("E2E weekly series").first().click();
  await page.getByRole("button", { name: "Edit" }).click();
  const editForm = page.locator("form").filter({
    has: page.getByRole("button", { name: "Save changes" }),
  });
  await expect(
    editForm.getByText("This edits the whole series. Dates start from the series origin."),
  ).toBeVisible();
  await expect(editForm.locator('input[name="date"]')).toHaveValue(fixture.originDay);
  page.once("dialog", (dialog) => dialog.accept());
  await editForm.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  expect(readSavedDay(fixture.recordId)).toBe(fixture.originDay);
}

test.describe("recurring occurrence edit", () => {
  test("month, day, week, and agenda keep the series start when occurrence 3 is saved unchanged", async ({
    page,
    context,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    try {
      fixture = seedFixture();
      const auth = readFixtureAuth("calendar-series");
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

      await page.goto(`/app/calendar?view=month`);
      await page.locator(`[data-day="${fixture.occurrenceDay}"]`).click();
      await saveOccurrenceUnchanged(page, fixture);

      await page.goto(`/app/calendar?view=day`);
      await saveOccurrenceUnchanged(page, fixture);

      await page.goto(`/app/calendar?view=week`);
      await saveOccurrenceUnchanged(page, fixture);

      await page.goto(`/app/calendar?view=agenda`);
      await saveOccurrenceUnchanged(page, fixture);
    } finally {
      if (fixture?.userId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      }
      clearFixtureAuth("calendar-series");
    }
  });

  test("failing series save shows one error and keeps the form values", async ({
    page,
    context,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    try {
      fixture = seedFixture();
      const auth = readFixtureAuth("calendar-series");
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
      await page.goto(`/app/calendar?view=day`);
      await page.getByText("E2E weekly series").first().click();
      await page.getByRole("button", { name: "Edit" }).click();
      const editForm = page.locator("form").filter({
        has: page.getByRole("button", { name: "Save changes" }),
      });
      await editForm.locator('input[name="title"]').fill("Kept title");
      runTsx("e2e/fixtures/delete-personal-event.ts", [fixture.recordId]);
      page.once("dialog", (dialog) => dialog.accept());
      await editForm.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Event not found.")).toHaveCount(1);
      await expect(editForm.locator('input[name="title"]')).toHaveValue("Kept title");
      expect(readSavedDay(fixture.recordId)).toBe(null);
    } finally {
      if (fixture?.userId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      }
      clearFixtureAuth("calendar-series");
    }
  });

  test("drag confirm moves the series by the delta; cancel moves nothing; failed drag rolls back", async ({
    page,
    context,
  }) => {
    test.skip(
      !canSeedTestDatabase(),
      "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
    );
    let fixture: Fixture | undefined;
    try {
      fixture = seedFixture();
      const auth = readFixtureAuth("calendar-series");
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
      const toDay = format(
        addDays(new Date(`${fixture.occurrenceDay}T12:00:00`), 1),
        "yyyy-MM-dd",
      );
      const movedOrigin = format(
        addDays(new Date(`${fixture.originDay}T12:00:00`), 1),
        "yyyy-MM-dd",
      );

      await page.goto("/app/calendar?view=month");
      const occurrenceChip = page
        .locator(
          `[data-day="${fixture.occurrenceDay}"] [data-event-id="personal:${fixture.recordId}:${fixture.occurrenceDay}"]`,
        )
        .filter({ visible: true });
      await expect(occurrenceChip).toBeVisible();
      page.once("dialog", (dialog) => dialog.dismiss());
      await dragOccurrence(page, fixture, fixture.occurrenceDay, toDay);
      expect(readSavedDay(fixture.recordId)).toBe(fixture.originDay);

      page.once("dialog", (dialog) => dialog.accept());
      await dragOccurrence(page, fixture, fixture.occurrenceDay, toDay);
      await expect
        .poll(() => readSavedDay(fixture!.recordId), { timeout: 15_000 })
        .toBe(movedOrigin);

      await page.reload();
      await expect(
        page
          .locator(
            `[data-day="${toDay}"] [data-event-id="personal:${fixture.recordId}:${toDay}"]`,
          )
          .filter({ visible: true }),
      ).toBeVisible();
      runTsx("e2e/fixtures/delete-personal-event.ts", [fixture.recordId]);
      const failTo = format(
        addDays(new Date(`${toDay}T12:00:00`), 1),
        "yyyy-MM-dd",
      );
      page.once("dialog", (dialog) => dialog.accept());
      await dragOccurrence(page, fixture, toDay, failTo);
      await expect(page.getByText("Event not found.")).toBeVisible();
      await expect(
        page
          .locator(
            `[data-day="${toDay}"] [data-event-id="personal:${fixture.recordId}:${toDay}"]`,
          )
          .filter({ visible: true }),
      ).toBeVisible();
    } finally {
      if (fixture?.userId) {
        runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      }
      clearFixtureAuth("calendar-series");
    }
  });
});
