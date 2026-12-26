import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("narrow theme layout", () => {
  it("paints the page background and keeps the header opaque", () => {
    const css = read("src/app/globals.css");
    assert.match(css, /html \{\s*background: var\(--background\);/);
    assert.match(css, /\.app-header \{/);
    assert.match(css, /safe-area-inset-top/);
    assert.doesNotMatch(css, /--header-bg: color-mix/);
    assert.doesNotMatch(css, /--header-bg: rgba\(/);
  });

  it("shrinks the wash on narrow screens and clears the chat button", () => {
    const css = read("src/app/globals.css");
    const layout = read("src/app/app/layout.tsx");
    const chat = read("src/app/components/floating-chat-widget.tsx");
    assert.match(css, /@media \(max-width: 820px\)/);
    assert.match(css, /ellipse 46% 24%/);
    assert.match(layout, /app-shell/);
    assert.match(css, /\.app-shell \{/);
    assert.match(chat, /chat-fab/);
  });

  it("recolors leftover white cards on dark themes", () => {
    const css = read("src/app/globals.css");
    assert.match(css, /\[data-theme="dark"\] \[class\*="bg-white"\]/);
    assert.match(css, /\[data-theme="owners"\] \[class\*="bg-white"\]/);
    assert.match(css, /#0a3d45 88%/);
    assert.match(css, /text-\[#9b2f22\]/);
    const preview = read("src/app/components/product-preview.tsx");
    assert.doesNotMatch(preview, /bg-white/);
    assert.match(preview, /var\(--panel-bg\)/);
  });
});
