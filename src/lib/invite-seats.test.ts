import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  FREE_INCLUDED_SEAT_UPSELL,
  inviteSeatWarning,
  inviteWouldExceedCap,
  reservedSeatCount,
  seatUsageLabel,
} from "./invite-seats";

function read(path: string) {
  return readFileSync(path, "utf8");
}

const freeFive = {
  plan: "FREE" as const,
  memberCount: 5,
  pendingInviteCount: 0,
  seatQuantity: 5,
  maxSeats: 10,
};

describe("invite seat warning", () => {
  it("warns before a Free workspace with 5 members invites a 6th", () => {
    assert.equal(reservedSeatCount(5, 0), 5);
    assert.equal(inviteWouldExceedCap(freeFive), true);
    assert.equal(inviteSeatWarning(freeFive), FREE_INCLUDED_SEAT_UPSELL);
    assert.match(seatUsageLabel(freeFive), /5 members/);
    assert.match(seatUsageLabel(freeFive), /0 pending invites/);
    assert.match(seatUsageLabel(freeFive), /5 seats/);
  });

  it("counts pending invites against the Free included seats", () => {
    const input = {
      ...freeFive,
      memberCount: 1,
      pendingInviteCount: 4,
    };
    assert.equal(reservedSeatCount(1, 4), 5);
    assert.equal(inviteWouldExceedCap(input), true);
    assert.equal(inviteSeatWarning(input), FREE_INCLUDED_SEAT_UPSELL);
    assert.match(seatUsageLabel(input), /4 pending invites/);
  });

  it("uses purchased Free extra seats as the cap", () => {
    const under = {
      ...freeFive,
      memberCount: 5,
      seatQuantity: 8,
    };
    assert.equal(inviteWouldExceedCap(under), false);
    assert.equal(inviteSeatWarning(under), null);
    assert.match(seatUsageLabel(under), /8 seats/);

    const full = { ...under, memberCount: 8 };
    assert.equal(inviteWouldExceedCap(full), false);
    assert.match(inviteSeatWarning(full) ?? "", /billed seat/);
  });

  it("keeps the accept-time upsell and counts pending invites when inviting", () => {
    const workspaces = read("src/app/actions/workspaces.ts");
    assert.match(workspaces, /countPendingWorkspaceInvites/);
    assert.match(workspaces, /assertCanAddMember\(workspaceId, reservedCount\)/);
    assert.match(
      workspaces,
      /assertCanAddMember\(invite\.workspaceId\)/,
    );

    const entitlements = read("src/lib/entitlements.ts");
    assert.match(entitlements, /FREE_INCLUDED_SEAT_UPSELL/);

    const page = read("src/app/app/w/[workspaceId]/page.tsx");
    assert.match(page, /inviteSeatWarning/);
    assert.match(page, /seatUsageLabel/);
    assert.match(page, /seatUsage=\{seatUsage\}/);

    const members = read("src/app/components/workspace-members-panel.tsx");
    assert.match(members, /seatUsage/);
    assert.match(members, /seatWarning/);
  });
});
