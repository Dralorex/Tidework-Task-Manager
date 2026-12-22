import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { clearFixtureAuth, readFixtureAuth } from "./fixtures/guard";

type Fixture = {
  userId: string;
  eventId: string;
  recordId: string;
  fromDay: string;
  toDay: string;
};

function runTsx(script: string, args: string[] = []): string {
  return execFileSync(
    "npx",
    ["tsx", script, ...args],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        E2E_ALLOW_TEST_DB: "1",
      },
    },
  ).trim();
}

function seedFixture(): Fixture {
  return JSON.parse(runTsx("e2e/fixtures/seed-calendar.ts")) as Fixture;
}

function readSavedDay(recordId: string): string | null {
  const raw = runTsx("e2e/fixtures/read-event-date.ts", [recordId]);
  return (JSON.parse(raw) as { day: string | null }).day;
}

function databaseConfigured() {
  return Boolean(
    process.env.rowgon_storage_DATABASE_URL ||
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL,
  );
}

test.describe("calendar HTML5 day drag", () => {
  test("moves a personal event onto another day via DataTransfer", async ({
    page,
    context,
  }) => {
    test.skip(!databaseConfigured(), "Needs a database URL to seed a calendar event.");
    const fixture = seedFixture();
    const auth = readFixtureAuth("calendar");
    try {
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

    await page.goto("/app/calendar?view=month");
    await expect(page.getByText("E2E drag me")).toBeVisible();

    await expect(
      page.locator(
        `[data-day="${fixture.fromDay}"] [data-event-id="${fixture.eventId}"]`,
      ),
    ).toBeVisible();

    await page.evaluate(
      ({ eventId, toDay }) => {
        const src = document.querySelector(`[data-event-id="${eventId}"]`);
        const dst = document.querySelector(`[data-day="${toDay}"]`);
        if (!src || !dst) {
          throw new Error(`Missing drag nodes: src=${!!src} dst=${!!dst}`);
        }
        const dt = new DataTransfer();
        dt.setData("text/calendar-event", eventId);
        src.dispatchEvent(
          new DragEvent("dragstart", {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
        dst.dispatchEvent(
          new DragEvent("dragenter", {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
        dst.dispatchEvent(
          new DragEvent("dragover", {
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
        src.dispatchEvent(
          new DragEvent("dragend", {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
      },
      { eventId: fixture.eventId, toDay: fixture.toDay },
    );

    await expect(
      page.locator(
        `[data-day="${fixture.toDay}"] [data-event-id="${fixture.eventId}"]`,
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Saving…")).toHaveCount(0);

    expect(readSavedDay(fixture.recordId)).toBe(fixture.toDay);
    } finally {
      runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
      clearFixtureAuth("calendar");
    }
  });
});
