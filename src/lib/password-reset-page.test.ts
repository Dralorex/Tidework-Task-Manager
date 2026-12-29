import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, mount } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";

describe("password reset screens", { skip: skipDb }, async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { prisma } = await import("./db");
  const copy = await import("./password-reset");
  const { requestPasswordResetAction } = await import("../app/actions/auth");

  it("explains username-only recovery on the page", async () => {
    const { default: Page } = await import("../app/forgot-password/page");
    const html = renderToStaticMarkup(createElement(Page));
    assert.match(html, /Username-only accounts/);
    assert.match(html, /Settings/);
  });

  it("answers a username-only account neutrally and offers a retry when lookup fails", async () => {
    const user = await makeUser(`pwpage_${Date.now()}`);
    try {
      assert.deepEqual(
        await requestPasswordResetAction(null, form({ identifier: user.username })),
        { ok: true, emailed: true },
      );
      // Postgres rejects a NUL byte, so the lookup itself fails.
      assert.deepEqual(
        await requestPasswordResetAction(null, form({ identifier: "a\u0000@b.test" })),
        { ok: false, error: copy.PASSWORD_RESET_RETRY_MESSAGE },
      );
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("moves to the code step and back to a different account", async () => {
    const { PasswordResetForm } = await import("../app/components/password-reset-form");
    const view = await mount(createElement(PasswordResetForm));
    try {
      await view.type('input[name="identifier"]', "nobody_here");
      await view.click("Send reset code");
      await view.until(() => view.text().includes(copy.PASSWORD_RESET_NEUTRAL_MESSAGE));
      assert.match(view.text(), /for nobody_here/);
      await view.click("Use a different account");
      assert.ok(view.button("Send reset code"));
      assert.equal(view.text().includes(copy.PASSWORD_RESET_NEUTRAL_MESSAGE), false);
    } finally {
      await view.unmount();
    }
  });
});
