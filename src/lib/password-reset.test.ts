import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  PASSWORD_RESET_NEUTRAL_MESSAGE,
  PASSWORD_RESET_USERNAME_ONLY_HELP,
  passwordResetPublicResult,
} from "./password-reset";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("password reset", () => {
  it("treats a nonexistent account as a neutral result", () => {
    assert.equal(passwordResetPublicResult(null), "neutral");
  });

  it("treats a username-only account as the same neutral result", () => {
    assert.equal(passwordResetPublicResult({ email: null }), "neutral");
  });

  it("sends a code only when the account has an email", () => {
    assert.equal(
      passwordResetPublicResult({ email: "derek@example.com" }),
      "send",
    );
  });

  it("keeps the public copy neutral and explains username-only recovery on the page", () => {
    assert.match(PASSWORD_RESET_NEUTRAL_MESSAGE, /If that account has an email/);
    assert.match(PASSWORD_RESET_USERNAME_ONLY_HELP, /Username-only accounts/);
    assert.match(PASSWORD_RESET_USERNAME_ONLY_HELP, /Settings/);
    assert.doesNotMatch(PASSWORD_RESET_USERNAME_ONLY_HELP, /@/);

    const page = read("src/app/forgot-password/page.tsx");
    assert.match(page, /PASSWORD_RESET_USERNAME_ONLY_HELP/);

    const action = read("src/app/actions/auth.ts");
    assert.match(action, /passwordResetPublicResult/);
    assert.match(action, /PASSWORD_RESET_RETRY_MESSAGE/);
    assert.doesNotMatch(action, /No email on this account/);

    const form = read("src/app/components/password-reset-form.tsx");
    const hookIndex = form.indexOf("useState(false)");
    const confirmIndex = form.indexOf("if (confirming)");
    assert.ok(hookIndex >= 0 && confirmIndex > hookIndex);
    assert.match(form, /PASSWORD_RESET_NEUTRAL_MESSAGE/);
    assert.match(form, /setRequestDismissed\(requestState\)/);
  });
});
