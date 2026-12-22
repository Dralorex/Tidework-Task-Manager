import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkoutQuoteError } from "./plans";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("stale UI", () => {
  it("updates a sent-back task without waiting for reload", () => {
    const sendBack = read("src/app/components/send-back-task-control.tsx");
    assert.match(sendBack, /publishTaskLiveUpdate/);
    assert.match(sendBack, /status: "CLAIMED"/);
    assert.match(sendBack, /router\.refresh\(\)/);

    const list = read("src/app/components/workspace-task-list.tsx");
    assert.match(list, /TASK_UPDATED_EVENT/);
    assert.match(list, /patch\.status \?\? task\.status/);
    assert.match(list, /task\.status === "IN_REVIEW"/);
  });

  it("disables Checkout and drops the stale total when seats are invalid", () => {
    assert.equal(checkoutQuoteError("ENTERPRISE", 0, 1), "Enter at least 1 seat.");
    assert.equal(
      checkoutQuoteError("FREE", 4, 5),
      "Seats must cover the 5 people already in this workspace.",
    );
    assert.equal(
      checkoutQuoteError("TEAM", 26, 5),
      "Team allows up to 25 seats.",
    );
    assert.equal(checkoutQuoteError("TEAM", 10, 5), null);

    const editor = read("src/app/components/workspace-billing-editor.tsx");
    assert.match(editor, /checkoutQuoteError/);
    assert.match(editor, /disabled=\{pending \|\| checkoutBlocked \|\| quoting\}/);
    assert.match(editor, /setQuote\(null\)/);
    assert.doesNotMatch(editor, /seats < 5/);

    const billing = read("src/app/actions/billing.ts");
    assert.match(billing, /checkoutQuoteError\(plan, seats, ent\.memberCount\)/);
    assert.doesNotMatch(
      billing,
      /Math\.max\(5, Math\.floor\(Number\(formData\.get\("seats"\)/,
    );
  });

  it("clears successful forms, keeps failed ones, and marks the sender online", () => {
    const forms = read("src/app/components/forms.tsx");
    assert.doesNotMatch(forms, /form\.reset\(\)/);
    assert.match(forms, /if \(result && !result\.ok\)/);
    assert.match(forms, /showAppToast/);
    assert.match(forms, /isNextRedirectError/);

    const composer = read("src/app/components/chat-composer.tsx");
    assert.match(composer, /markLocalChatOnline/);
    assert.match(composer, /Sending…/);

    const presence = read("src/app/components/chat-presence.tsx");
    assert.match(presence, /export function markLocalChatOnline/);
    assert.match(presence, /m\.userId === opts\.selfId/);
  });
});
