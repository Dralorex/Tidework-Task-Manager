import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  chatStorageLabel,
  monthlyTotalCents,
  PLANS,
  seatCapLabel,
  taskHistoryAllowanceBytes,
  taskHistoryLabel,
} from "./plans";

describe("published plan prices", () => {
  it("matches the monthly totals Billing charges", () => {
    assert.equal(PLANS.FREE.baseMonthlyCents, 0);
    assert.equal(PLANS.TEAM.baseMonthlyCents, 1200);
    assert.equal(PLANS.BUSINESS.baseMonthlyCents, 3000);
    assert.equal(PLANS.ENTERPRISE.baseMonthlyCents, 8000);
    assert.equal(monthlyTotalCents("FREE", 10), 1250);
    assert.equal(monthlyTotalCents("TEAM", 10), 2450);
    assert.equal(monthlyTotalCents("TEAM", 25), 6200);
    assert.equal(monthlyTotalCents("BUSINESS", 50), 20500);
    assert.equal(monthlyTotalCents("ENTERPRISE", 200), 150500);
  });

  it("publishes the seat caps and the storage Billing enforces", () => {
    assert.equal(seatCapLabel("FREE"), "Up to 10 seats");
    assert.equal(seatCapLabel("TEAM"), "Up to 25 seats");
    assert.equal(seatCapLabel("BUSINESS"), "Up to 100 seats");
    assert.equal(seatCapLabel("ENTERPRISE"), "Unlimited seats");
    assert.equal(taskHistoryLabel("FREE"), "56 MB");
    assert.equal(taskHistoryLabel("TEAM"), "104 MB");
    assert.equal(taskHistoryLabel("BUSINESS"), "296 MB");
    assert.equal(taskHistoryLabel("ENTERPRISE"), "552 MB");
    assert.equal(chatStorageLabel("FREE"), "100 MB");
    assert.equal(chatStorageLabel("TEAM"), "1 GB");
    assert.equal(chatStorageLabel("BUSINESS"), "5 GB");
    assert.equal(chatStorageLabel("ENTERPRISE"), "10 GB");
  });

  it("keeps history and chat allowances at 5 and 10 seats, and hides file-sharing storageBytes", () => {
    assert.equal(taskHistoryLabel("FREE", 5), "56 MB");
    assert.equal(taskHistoryLabel("TEAM", 5), "104 MB");
    assert.equal(taskHistoryLabel("BUSINESS", 5), "296 MB");
    assert.equal(taskHistoryLabel("ENTERPRISE", 5), "552 MB");
    assert.equal(taskHistoryLabel("FREE", 10), "96 MB");
    assert.equal(taskHistoryLabel("TEAM", 10), "144 MB");
    assert.equal(taskHistoryLabel("BUSINESS", 10), "336 MB");
    assert.equal(taskHistoryLabel("ENTERPRISE", 10), "592 MB");
    assert.equal(taskHistoryAllowanceBytes("FREE", 10), 96 * 1024 * 1024);

    assert.equal(PLANS.TEAM.storageBytes, 5 * 1024 * 1024 * 1024);
    assert.equal(PLANS.BUSINESS.storageBytes, 50 * 1024 * 1024 * 1024);
    assert.equal(PLANS.ENTERPRISE.storageBytes, 100 * 1024 * 1024 * 1024);

    const pricing = readFileSync("src/app/pricing/page.tsx", "utf8");
    const cards = readFileSync("src/app/components/plan-cards.tsx", "utf8");
    const home = readFileSync("src/app/page.tsx", "utf8");
    for (const source of [pricing, cards, home]) {
      assert.doesNotMatch(source, /storageBytes/);
      assert.doesNotMatch(source, /100 GB/);
      assert.doesNotMatch(source, /50 GB/);
    }
    assert.match(pricing, /1 workspace/);
    assert.match(pricing, /Task discussion counts/);
  });
});
