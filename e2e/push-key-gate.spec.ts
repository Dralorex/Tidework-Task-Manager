import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";

type Fixture = {
  cookieName: string;
  cookieValue: string;
};

function seedMember(): Fixture {
  const raw = execFileSync("npx", ["tsx", "e2e/fixtures/seed-push-member.ts"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
  return JSON.parse(raw) as Fixture;
}

test.describe("push key repair gate", () => {
  test.skip(
    !process.env.DATABASE_URL && !process.env.rowgon_storage_DATABASE_URL,
    "Needs a database to sign in a normal user.",
  );

  test("a normal user cannot see the repair form or change keys", async ({
    page,
    context,
    request,
  }) => {
    const fixture = seedMember();
    await context.addCookies([
      {
        name: fixture.cookieName,
        value: fixture.cookieValue,
        url: "http://127.0.0.1:3000",
      },
    ]);

    await page.goto("/app/settings/phone");
    await expect(page.getByText("Repair push keys")).toHaveCount(0);
    await expect(page.getByLabel("Private key")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Rotate to a fresh pair" })).toHaveCount(0);

    const denied = await request.post("/api/push/vapid-repair", {
      data: { rotate: true },
    });
    expect(denied.status()).toBe(403);
    const body = (await denied.json()) as { ok?: boolean; error?: string; privateKey?: string };
    expect(body.ok).toBe(false);
    expect(body.privateKey).toBeUndefined();
    expect(body.error).toMatch(/site admin/i);
  });
});
