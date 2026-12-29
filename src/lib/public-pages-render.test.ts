import assert from "node:assert/strict";
import { before, describe, it, mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PLANS } from "./plans";

mock.module("@/lib/auth", {
  namedExports: { getCurrentUser: async () => null },
});

async function renderPages() {
  const { default: PricingPage } = await import("../app/pricing/page");
  const { default: HomePage } = await import("../app/page");
  const { PlanCards } = await import("../app/components/plan-cards");
  return {
    pricing: renderToStaticMarkup(createElement(PricingPage)),
    home: renderToStaticMarkup(await HomePage()),
    cards: renderToStaticMarkup(createElement(PlanCards)),
  };
}

describe("public plan pages", () => {
  let pages: Awaited<ReturnType<typeof renderPages>>;

  before(async () => {
    pages = await renderPages();
  });

  it("never advertises the file-sharing storage sizes", () => {
    for (const html of Object.values(pages)) {
      assert.doesNotMatch(html, /100 GB/);
      assert.doesNotMatch(html, /50 GB/);
    }
  });

  it("renders the same pages whatever PLANS storageBytes holds", async () => {
    const original = Object.values(PLANS).map((plan) => plan.storageBytes);
    try {
      for (const plan of Object.values(PLANS)) {
        (plan as { storageBytes: number }).storageBytes = 777 * 1024 ** 3;
      }
      assert.deepEqual(await renderPages(), pages);
    } finally {
      Object.values(PLANS).forEach((plan, index) => {
        (plan as { storageBytes: number }).storageBytes = original[index]!;
      });
    }
  });

  it("states the workspace limit and that discussion counts", () => {
    assert.match(pages.pricing, /1 workspace/);
    assert.match(pages.pricing, /Task discussion counts/);
  });
});
