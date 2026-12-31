import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { DISPLAY_THEMES, isDisplayThemeId, parseDisplayTheme } from "./theme";
import { makeUser, mockNext, mount, session } from "./test-support/server";
import { onboardingAudience, onboardingChooserCopy } from "./workspace-onboarding";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `p17_${Date.now()}`;

// Page titles, the 404 page, motion, and theme colors need a real browser:
// see e2e/theme-layout.spec.ts.

function findElement(node: unknown, type: unknown): { props: Record<string, unknown> } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const element = node as { type: unknown; props: Record<string, unknown> };
  if (element.type === type) return element;
  for (const value of Object.values(element.props)) {
    const hit = findElement(value, type);
    if (hit) return hit;
  }
  return null;
}

describe("prompt 17 polish", { skip: skipDb }, async () => {
  const { createElement } = await import("react");
  const { prisma } = await import("./db");
  const users: Awaited<ReturnType<typeof makeUser>>[] = [];
  let workspaceId = "";

  before(async () => {
    users.push(await makeUser(stamp), await makeUser(`${stamp}_m`));
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: users[0]!.id,
        memberships: { create: { userId: users[0]!.id, role: "OWNER" } },
      },
    });
    workspaceId = workspace.id;
  });

  after(async () => {
    session.token = "";
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    await prisma.$disconnect();
  });

  it("uses exclusive radios for sign-in length and warns on Forever", async () => {
    const { SignInDurationFields } = await import(
      "../app/components/sign-in-duration-fields"
    );
    const { parseSignInDuration } = await import("./auth");
    const view = await mount(createElement(SignInDurationFields));
    const inputs = () => [...view.host.querySelectorAll("input")];
    const checked = () => inputs().filter((i) => i.checked).map((i) => i.value);
    try {
      assert.ok(inputs().every((i) => i.type === "radio" && i.name === "signInDuration"));
      assert.deepEqual(checked(), ["session"]);
      assert.match(view.text(), /This session only/);
      assert.doesNotMatch(view.text(), /shared or public computer/);
      await view.open('input[value="7"]');
      assert.deepEqual(checked(), ["7"]);
      await view.open('input[value="forever"]');
      assert.deepEqual(checked(), ["forever"]);
      assert.match(view.text(), /shared or public computer/);
    } finally {
      await view.unmount();
    }
    assert.equal(parseSignInDuration("forever"), "forever");
    assert.equal(parseSignInDuration("anything else"), "session");
  });

  it("drops touch-only email wording and lists the public pages", async () => {
    const { SignUpForm } = await import("../app/components/signup-form");
    const { default: sitemap } = await import("../app/sitemap");
    const view = await mount(createElement(SignUpForm, { action: async () => null }));
    try {
      assert.match(view.text(), /Focus the field/);
      assert.doesNotMatch(view.text(), /Tap @gmail/);
    } finally {
      await view.unmount();
    }
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    assert.deepEqual(paths.sort(), [
      "/",
      "/forgot-password",
      "/login",
      "/pricing",
      "/signup",
    ]);
  });

  it("explains workspace, folder, and claim by role", async () => {
    assert.equal(onboardingAudience({ canEdit: true, memberCount: 1 }), "solo");
    assert.equal(onboardingAudience({ canEdit: true, memberCount: 3 }), "owner");
    assert.equal(onboardingAudience({ canEdit: false, memberCount: 4 }), "member");
    assert.match(onboardingChooserCopy("solo").body, /folder/);
    assert.match(onboardingChooserCopy("owner").body, /claim/);
    assert.match(onboardingChooserCopy("member").body, /claim a task/);

    const { OnboardingChooser } = await import("../app/components/onboarding-chooser");
    const { WorkspaceOnboardingProvider } = await import(
      "../app/components/workspace-onboarding-context"
    );
    for (const audience of ["solo", "owner", "member"] as const) {
      localStorage.clear();
      const view = await mount(
        createElement(WorkspaceOnboardingProvider, {
          workspaceId: `${stamp}-${audience}`,
          forceShow: false,
          hasFolder: false,
          hasTask: false,
          inFolder: false,
          hasRole: false,
          canManageRoles: audience !== "member",
          canEdit: audience !== "member",
          audience,
          children: createElement(OnboardingChooser),
        }),
      );
      try {
        assert.ok(view.text().includes(onboardingChooserCopy(audience).body), audience);
      } finally {
        await view.unmount();
      }
    }

    // The workspace page hands the chooser the audience for this viewer.
    const { default: WorkspacePage } = await import("../app/app/w/[workspaceId]/page");
    const audienceOnPage = async (token: string) => {
      session.token = token;
      const tree = await WorkspacePage({
        params: Promise.resolve({ workspaceId }),
        searchParams: Promise.resolve({}),
      });
      return findElement(tree, WorkspaceOnboardingProvider)!.props.audience;
    };
    assert.equal(await audienceOnPage(users[0]!.token), "solo");
    await prisma.membership.create({
      data: { workspaceId, userId: users[1]!.id, role: "MEMBER" },
    });
    assert.equal(await audienceOnPage(users[0]!.token), "owner");
    assert.equal(await audienceOnPage(users[1]!.token), "member");
  });

  it("offers a Colorblind choice on the Display settings page", async () => {
    assert.equal(isDisplayThemeId("colorblind"), true);
    assert.equal(parseDisplayTheme("colorblind"), "colorblind");
    assert.ok(DISPLAY_THEMES.some((theme) => theme.id === "colorblind"));

    const { default: DisplaySettingsPage } = await import(
      "../app/app/settings/display/page"
    );
    const { DisplayThemeSettings } = await import(
      "../app/components/display-theme-settings"
    );
    session.token = users[0]!.token;
    const settings = findElement(await DisplaySettingsPage(), DisplayThemeSettings)!;
    const view = await mount(createElement(DisplayThemeSettings, settings.props as never));
    try {
      assert.match(view.text(), /Colorblind/);
    } finally {
      await view.unmount();
    }
  });
});
