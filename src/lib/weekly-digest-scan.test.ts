import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { DIGEST_MAX_PAGES, DIGEST_PAGE_SIZE } from "./digest-bounds";
import { prisma } from "./db";
import { buildWeeklyDigest, weeklyDigestEmail } from "./weekly-digest";

const skipDb = !canSeedTestDatabase();
const stamp = `digest-scan-${Date.now()}`;

describe("weekly digest scan", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  let userId = "";
  let workspaceId = "";

  before(async () => {
    const user = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    userId = user.id;
    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId: user.id },
    });
    workspaceId = workspace.id;
    await prisma.membership.create({
      data: { workspaceId, userId, role: "OWNER" },
    });
    const folder = await prisma.folder.create({
      data: { workspaceId, name: `${stamp}-folder` },
    });
    const farDue = new Date("2027-06-01T12:00:00.000Z");
    const total = DIGEST_PAGE_SIZE * DIGEST_MAX_PAGES + 1;
    const rows = Array.from({ length: total }, (_, index) => ({
      workspaceId,
      folderId: folder.id,
      name: `${stamp}-task-${index}`,
      createdById: userId,
      status: "OPEN" as const,
      dueDate: farDue,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await prisma.task.createMany({ data: rows.slice(i, i + 500) });
    }
  });

  after(async () => {
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
    }
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => null);
    }
  });

  it("marks empty buckets truncated when the scan hits the page cap", async () => {
    const digest = await buildWeeklyDigest(userId);
    assert.ok(digest);
    assert.equal(digest!.overdue.length, 0);
    assert.equal(digest!.dueSoon.length, 0);
    assert.equal(digest!.truncated.overdue, true);
    assert.equal(digest!.truncated.dueSoon, true);
    assert.equal(digest!.truncated.inReview, true);
    assert.equal(digest!.truncated.claimedOpen, true);
    const email = weeklyDigestEmail(digest!);
    assert.match(email.html, /Showing first 0/);
    assert.match(email.text, /Showing first 0/);
    assert.doesNotMatch(email.subject, /clear seas/);
  });
});
