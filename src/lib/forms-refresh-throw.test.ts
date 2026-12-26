import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("commit-then-refresh forms", () => {
  it("keeps a committed save successful when refresh throws", () => {
    const inline = read("src/app/components/forms.tsx");
    assert.match(inline, /Saved\. Reload if the page does not update/);
    assert.match(inline, /setLocked\(true\)/);
    assert.match(inline, /setPending\(false\)/);
    assert.doesNotMatch(
      inline,
      /ok: false,\s*error: "Saved\. Reload if the page does not update\."/,
    );

    const eventForm = read("src/app/components/calendar-board.tsx");
    assert.match(eventForm, /Saved\. Reload if the page does not update/);
    assert.match(eventForm, /setLocked\(true\)/);
    assert.match(eventForm, /setPending\(false\)/);

    const discussion = read("src/app/components/task-discussion.tsx");
    assert.match(discussion, /catch \{/);
    assert.match(discussion, /Saved\. Reload if the discussion does not update/);

    const billing = read("src/app/components/workspace-billing-editor.tsx");
    assert.match(billing, /setCodeError\(null\)/);
    assert.match(billing, /Saved\. Reload if the page does not update/);

    const approval = read("src/app/components/approval-required-settings.tsx");
    assert.match(approval, /setSaved\(true\)/);
    assert.match(approval, /router\.refresh\(\)/);
    assert.match(approval, /Saved\. Reload if the page does not update/);

    const apply = read("src/app/components/workspace-billing-editor.tsx");
    assert.match(apply, /Saved\. Reload if the page does not update/);

    const roles = read("src/app/components/workspace-roles-panel.tsx");
    assert.match(roles, /Saved\. Reload if the page does not update/);
  });
});
