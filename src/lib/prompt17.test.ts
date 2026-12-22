import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  DISPLAY_THEMES,
  isDisplayThemeId,
  parseDisplayTheme,
} from "./theme";
import {
  onboardingAudience,
  onboardingChooserCopy,
} from "./workspace-onboarding";
import { URGENCY_EDGE } from "./urgency";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("prompt 17 polish", () => {
  it("keeps page fade-in visible and respects reduced motion", () => {
    const css = read("src/app/globals.css");
    const rise = css.slice(
      css.indexOf("@keyframes tide-rise"),
      css.indexOf("@keyframes tide-swell"),
    );
    assert.doesNotMatch(rise, /opacity:\s*0/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /\.animate-tide-rise/);
    const reduced = css.slice(css.indexOf("prefers-reduced-motion: reduce"));
    assert.match(reduced, /\.animate-tide-rise/);
    assert.match(reduced, /animation: none/);
  });

  it("uses exclusive radios for sign-in length and warns on Forever", () => {
    const fields = read("src/app/components/sign-in-duration-fields.tsx");
    assert.match(fields, /type="radio"/);
    assert.doesNotMatch(fields, /type="checkbox"/);
    assert.match(fields, /name="signInDuration"/);
    assert.match(fields, /This session only/);
    assert.match(fields, /shared or public computer/);
    const auth = read("src/lib/auth.ts");
    assert.match(auth, /if \(value === "forever"\) return "forever"/);
    assert.match(auth, /return "session"/);
  });

  it("gives public pages distinct titles and a branded 404", () => {
    const layout = read("src/app/layout.tsx");
    assert.match(layout, /template: "%s · Rowgon"/);
    assert.match(read("src/app/login/page.tsx"), /title: "Sign in"/);
    assert.match(read("src/app/signup/page.tsx"), /title: "Create account"/);
    assert.match(read("src/app/pricing/page.tsx"), /title: "Pricing"/);
    assert.match(read("src/app/forgot-password/page.tsx"), /title: "Reset password"/);
    const notFound = read("src/app/not-found.tsx");
    assert.match(notFound, /Page not found/);
    assert.match(notFound, /href="\/"/);
    assert.match(notFound, /Back home/);
  });

  it("drops touch-only email wording and keeps one homepage nav", () => {
    const signup = read("src/app/components/signup-form.tsx");
    assert.doesNotMatch(signup, /Tap @gmail/);
    assert.match(signup, /Focus the field/);
    const home = read("src/app/page.tsx");
    assert.equal(home.split("<PublicNav").length - 1, 1);
    assert.doesNotMatch(home, /Sign in/);
    const sitemap = read("src/app/sitemap.ts");
    assert.match(sitemap, /\/pricing/);
    assert.match(sitemap, /\/login/);
    assert.match(sitemap, /\/signup/);
    assert.match(sitemap, /\/forgot-password/);
  });

  it("explains workspace, folder, and claim by role", () => {
    assert.equal(onboardingAudience({ canEdit: true, memberCount: 1 }), "solo");
    assert.equal(onboardingAudience({ canEdit: true, memberCount: 3 }), "owner");
    assert.equal(onboardingAudience({ canEdit: false, memberCount: 4 }), "member");
    assert.match(onboardingChooserCopy("solo").body, /folder/);
    assert.match(onboardingChooserCopy("owner").body, /claim/);
    assert.match(onboardingChooserCopy("member").body, /claim a task/);
    const chooser = read("src/app/components/onboarding-chooser.tsx");
    assert.match(chooser, /onboardingChooserCopy/);
    const ctx = read("src/app/components/workspace-onboarding-context.tsx");
    assert.match(ctx, /audience === "member"/);
    const workspace = read("src/app/app/w/[workspaceId]/page.tsx");
    assert.match(workspace, /onboardingAudience/);
  });

  it("ships a Colorblind Display theme instead of claiming a missing palette", () => {
    assert.equal(isDisplayThemeId("colorblind"), true);
    assert.equal(parseDisplayTheme("colorblind"), "colorblind");
    assert.ok(DISPLAY_THEMES.some((theme) => theme.id === "colorblind"));
    const css = read("src/app/globals.css");
    assert.match(css, /\[data-theme="colorblind"\]/);
    assert.match(css, /#0072b2/);
    assert.match(css, /#d55e00/);
    assert.equal(URGENCY_EDGE.critical, "var(--tide-coral)");
    assert.equal(URGENCY_EDGE.medium, "var(--tide-sea)");
    const display = read("src/app/app/settings/display/page.tsx");
    assert.match(display, /Colorblind/);
  });
});
