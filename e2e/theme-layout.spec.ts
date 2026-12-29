/**
 * Styling rules that only a real browser can show: themes, narrow screens,
 * motion, page titles, and the 404 page.
 */
import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { URGENCY_EDGE } from "../src/lib/urgency";
import { canSeedTestDatabase, clearFixtureAuth, readFixtureAuth } from "./fixtures/guard";

const DARK_THEMES = ["dark", "night", "burn", "owners"];
const ALL_THEMES = ["cool", "light", "beach", "gray", "peach", "colorblind", ...DARK_THEMES];
const NARROW = { width: 390, height: 800 };
const WIDE = { width: 1200, height: 800 };

function runTsx(script: string, args: string[] = []) {
  return execFileSync("npx", ["tsx", script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env },
  }).trim();
}

const setTheme = (page: Page, theme: string) =>
  page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), theme);

/** Adds a probe with these classes and returns what the browser paints. */
async function paint(page: Page, className: string, inlineStyle = "") {
  return page.evaluate(
    ([classes, style]) => {
      const probe = document.createElement("div");
      probe.className = classes!;
      probe.setAttribute("style", `transition: none; animation: none; ${style}`);
      probe.textContent = "probe";
      document.body.append(probe);
      // Let the browser turn any color into plain 0-255 channels.
      const channels = (color: string) => {
        const context = Object.assign(document.createElement("canvas"), {
          width: 1,
          height: 1,
        }).getContext("2d", { willReadFrequently: true })!;
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const computed = getComputedStyle(probe);
      const result = {
        background: channels(computed.backgroundColor),
        color: channels(computed.color),
        page: channels(getComputedStyle(document.body).backgroundColor),
        root: channels(getComputedStyle(document.documentElement).backgroundColor),
        border: channels(computed.borderTopColor),
      };
      probe.remove();
      return result;
    },
    [className, inlineStyle],
  );
}

function contrast(first: number[], second: number[]) {
  const luminance = ([r, g, b]: number[]) => {
    const linear = [r!, g!, b!].map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

test.describe("public pages", () => {
  test("have their own titles, one navigation bar, and a branded 404", async ({ page }) => {
    for (const [path, title] of [
      ["/login", "Sign in · Rowgon"],
      ["/signup", "Create account · Rowgon"],
      ["/pricing", "Pricing · Rowgon"],
      ["/forgot-password", "Reset password · Rowgon"],
    ]) {
      await page.goto(path!);
      await expect(page).toHaveTitle(title!);
    }

    await page.goto("/");
    await expect(page.getByRole("navigation")).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveCount(1);

    const missing = await page.goto("/no-such-page");
    expect(missing?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back home" })).toHaveAttribute("href", "/");
  });

  test("never hides content while fading in, and respects reduced motion", async ({ page }) => {
    await page.goto("/");
    // Signed-in panels use this class; the rule itself is global.
    await page.evaluate(() => {
      const panel = document.createElement("p");
      panel.id = "rise-probe";
      panel.className = "animate-tide-rise";
      panel.textContent = "rising";
      document.body.append(panel);
    });
    const rising = page.locator("#rise-probe");
    // Freeze the animation on its first frame: the text must already be visible.
    const firstFrame = await rising.evaluate((element) => {
      const animations = element.getAnimations();
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = 0;
      }
      return { count: animations.length, opacity: getComputedStyle(element).opacity };
    });
    expect(firstFrame.count).toBeGreaterThan(0);
    expect(Number(firstFrame.opacity)).toBeGreaterThan(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(rising).toHaveCSS("animation-name", "none");
  });

  test("recolors white cards and red text on dark themes", async ({ page }) => {
    await page.goto("/");
    for (const theme of DARK_THEMES) {
      await setTheme(page, theme);
      const card = await paint(page, "bg-white text-[#0A3D45]");
      expect(card.background.slice(0, 3), theme).not.toEqual([255, 255, 255]);
      expect(contrast(card.color, card.background), theme).toBeGreaterThanOrEqual(4.5);
      const warning = await paint(page, "text-[#9b2f22]");
      expect(contrast(warning.color, warning.page), theme).toBeGreaterThanOrEqual(4.5);
      // The homepage preview card follows the theme too.
      const preview = await page
        .locator("figure.tide-panel article")
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(preview, theme).not.toMatch(/^rgba?\(255, 255, 255/);
    }
  });

  test("swaps in the colorblind palette", async ({ page }) => {
    await page.goto("/");
    const edge = (value: string) =>
      paint(page, "", `border: 4px solid ${value}`).then((painted) => painted.border.slice(0, 3));
    await setTheme(page, "colorblind");
    expect(await edge(URGENCY_EDGE.critical)).toEqual([213, 94, 0]);
    expect(await edge(URGENCY_EDGE.medium)).toEqual([0, 114, 178]);
    await setTheme(page, "cool");
    expect(await edge(URGENCY_EDGE.critical)).not.toEqual([213, 94, 0]);
  });
});

test.describe("signed-in layout", () => {
  test.skip(
    !canSeedTestDatabase(),
    "Needs E2E_ALLOW_TEST_DB=1 and a local or test-named database.",
  );
  let fixture: { userId: string } | undefined;

  test.beforeAll(() => {
    fixture = JSON.parse(runTsx("e2e/fixtures/seed-task-delete.ts"));
  });

  test.afterAll(() => {
    if (fixture?.userId) runTsx("e2e/fixtures/cleanup-user.ts", [fixture.userId]);
    clearFixtureAuth("task-delete");
  });

  async function signIn(context: BrowserContext) {
    const auth = readFixtureAuth("task-delete");
    await context.addCookies([
      {
        name: auth.cookieName!,
        value: auth.cookieValue!,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
  }

  test("paints the whole page and keeps the header opaque in every theme", async ({
    page,
    context,
  }) => {
    await signIn(context);
    await page.setViewportSize(NARROW);
    await page.goto("/app");
    const header = page.locator(".app-header");
    await expect(header).toBeVisible();
    for (const theme of ALL_THEMES) {
      await setTheme(page, theme);
      const painted = await paint(page, "", "background: var(--background)");
      expect(painted.root, theme).toEqual(painted.background);
      const headerPaint = await header.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      // rgb() or a color without "/ alpha" is fully opaque.
      expect(headerPaint, theme).not.toMatch(/^rgba\(|\/\s*0?\.\d+\)|transparent/);
    }
  });

  test("keeps the header below a phone notch", async ({ page, context }) => {
    await signIn(context);
    await page.setViewportSize(NARROW);
    await page.goto("/app");
    const header = page.locator(".app-header");
    const paddingTop = () =>
      header.evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    const before = await paddingTop();
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setSafeAreaInsetsOverride" as never, {
      insets: { top: 47 },
    } as never);
    await expect.poll(paddingTop).toBeGreaterThanOrEqual(Math.max(before, 47));
  });

  test("shrinks the wash on narrow screens and clears the chat button", async ({
    page,
    context,
  }) => {
    await signIn(context);
    await page.setViewportSize(WIDE);
    await page.goto("/app");
    const shell = page.locator(".app-shell");
    const wash = () => shell.evaluate((element) => getComputedStyle(element).backgroundImage);
    const wide = await wash();
    await page.setViewportSize(NARROW);
    const narrow = await wash();
    expect(narrow).not.toBe(wide);
    expect(narrow).toContain("46% 24%");

    // With the page scrolled to the end, the content stops above the chat button.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const fab = await page.locator(".chat-fab").boundingBox();
    const content = await page.locator(".app-shell main").boundingBox();
    const padding = await shell.evaluate(
      (element) => parseFloat(getComputedStyle(element).paddingBottom),
    );
    expect(fab && content).toBeTruthy();
    expect(padding).toBeGreaterThanOrEqual(NARROW.height - fab!.y);
  });

  test("keeps the calendar event form inside a narrow screen", async ({ page, context }) => {
    await signIn(context);
    await page.setViewportSize(NARROW);
    await page.goto("/app/calendar");
    await page.locator("summary", { hasText: "Add event" }).click();
    const form = page.locator("details form").first();
    await form.getByRole("checkbox").uncheck();
    const fields = form.locator("input:visible, select:visible");
    expect(await fields.count()).toBeGreaterThan(3);
    for (const field of await fields.all()) {
      const box = (await field.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(NARROW.width);
    }
  });
});
