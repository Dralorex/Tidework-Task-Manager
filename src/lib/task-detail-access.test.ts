import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
  canSeedTestDatabase,
  randomSessionToken,
} from "../../e2e/fixtures/guard";

let sessionToken = "";

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) =>
        name === "rowgon_session" && sessionToken
          ? { value: sessionToken }
          : undefined,
      set: () => {},
      delete: () => {},
    }),
    headers: async () => new Headers(),
  },
});

mock.module("next/cache", {
  namedExports: {
    revalidatePath: () => {},
    revalidateTag: () => {},
  },
});

mock.module("next/navigation", {
  namedExports: {
    redirect: (url: string) => {
      const error = new Error("NEXT_REDIRECT") as Error & { digest: string };
      error.digest = `NEXT_REDIRECT;replace;${url};307;`;
      throw error;
    },
  },
});

import { prisma } from "./db";

const skipDb = !canSeedTestDatabase();
const stamp = `sec_detail_${Date.now()}`;

describe(
  "task detail folder access",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    let ownerId = "";
    let memberId = "";
    let workspaceId = "";
    let hiddenTaskId = "";
    let memberToken = "";

    before(async () => {
      const owner = await prisma.user.create({
        data: { username: `${stamp}_owner`, passwordHash: "x" },
      });
      ownerId = owner.id;
      const member = await prisma.user.create({
        data: { username: `${stamp}_member`, passwordHash: "x" },
      });
      memberId = member.id;
      memberToken = randomSessionToken();
      await prisma.session.create({
        data: {
          token: memberToken,
          userId: member.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const workspace = await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: owner.id,
          memberships: {
            create: [
              { userId: owner.id, role: "OWNER" },
              { userId: member.id, role: "MEMBER" },
            ],
          },
        },
      });
      workspaceId = workspace.id;
      const role = await prisma.workspaceRole.create({
        data: { workspaceId: workspace.id, name: "Insiders" },
      });
      const hidden = await prisma.folder.create({
        data: {
          workspaceId: workspace.id,
          name: "Hidden",
          hideFromUnauthorized: true,
          requiredRoles: {
            create: {
              roleId: role.id,
              canView: true,
              canClaim: true,
              canReview: false,
              canAdmin: false,
            },
          },
        },
      });
      hiddenTaskId = (
        await prisma.task.create({
          data: {
            workspaceId: workspace.id,
            folderId: hidden.id,
            name: "Secret checklist task",
            createdById: owner.id,
            checklistItems: { create: { label: "private-step", sortOrder: 0 } },
            comments: {
              create: { authorId: owner.id, body: "private-comment" },
            },
            activities: {
              create: {
                actorId: owner.id,
                type: "created",
                message: "created secret",
              },
            },
          },
        })
      ).id;
    });

    after(async () => {
      sessionToken = "";
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      if (ownerId || memberId) {
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, memberId].filter(Boolean) } },
        });
      }
    });

    it("returns nothing from a hidden-folder task on a seeded database", async () => {
      const { loadTaskDetailAction } = await import("../app/actions/task-detail");
      sessionToken = memberToken;
      const detail = await loadTaskDetailAction(hiddenTaskId);
      const missing = await loadTaskDetailAction("missing-task-id");
      assert.equal(detail.ok, false);
      assert.equal(missing.ok, false);
      assert.equal("checklistItems" in detail, false);
      assert.equal("activities" in detail, false);
      assert.equal("comments" in detail, false);
      assert.equal("name" in detail, false);
      assert.equal(JSON.stringify(detail).includes("private-step"), false);
      assert.equal(JSON.stringify(detail).includes("private-comment"), false);
      if (!detail.ok && !missing.ok) {
        assert.equal(detail.error, missing.error);
        assert.deepEqual(Object.keys(detail).sort(), Object.keys(missing).sort());
      }
    });
  },
);
