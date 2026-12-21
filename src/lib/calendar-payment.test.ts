import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dateOnlyKey, formatDateOnly } from "./calendar-date";
import {
  nextPaymentCalendarDate,
  nextPaymentDayKey,
} from "./calendar-payment";

const DENVER = "America/Denver";

const paid = {
  currentPeriodEnd: new Date("2026-12-22T04:30:00.000Z"), // Dec 21, 9:30 PM MST
  stripeSubscriptionId: "sub_123",
  cancelAtPeriodEnd: false,
  compAllPlans: false,
  discountEndsAt: null,
};

describe("calendar next payment", () => {
  it("places a Denver renewal on the local payment day", () => {
    assert.equal(nextPaymentDayKey(paid, DENVER), "2026-12-21");
    const stored = nextPaymentCalendarDate(paid, DENVER);
    assert.ok(stored);
    assert.equal(dateOnlyKey(stored), "2026-12-21");
    assert.equal(formatDateOnly(stored), "Dec 21, 2026");
  });

  it("skips a plan that will not charge again", () => {
    assert.equal(
      nextPaymentDayKey({ ...paid, cancelAtPeriodEnd: true }, DENVER),
      null,
    );
    assert.equal(
      nextPaymentDayKey(
        { ...paid, compAllPlans: true, discountEndsAt: null },
        DENVER,
      ),
      null,
    );
    assert.equal(
      nextPaymentDayKey({ ...paid, stripeSubscriptionId: null }, DENVER),
      null,
    );
  });
});
