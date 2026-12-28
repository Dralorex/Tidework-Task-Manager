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
import { loadCalendarTasks } from "./calendar-tasks";
import { loadMembershipFolderAccess } from "./folder-access";
import { searchTaskRelevance } from "./task-search";
import { buildWeeklyDigest } from "./weekly-digest";
import { syncDeadlineNotifications } from "./deadline-notifications";
import {
  notificationNeedsTaskCopyCheck,
  notificationShowsTaskCopy,
} from "./notification-task-copy";

const skipDb = !canSeedTestDatabase();
const stamp = `readpath_${Date.now()}`;

describe(
  "hidden folder read paths",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    let ownerId = "";
    let memberId = "";
    let workspaceId = "";
    let hiddenFolderId = "";
    let openFolderId = "";
    let hiddenTaskId = "";
    let openTaskId = "";
    let memberToken = "";
    let memberMembershipId = "";

    before(async () => {
      const owner = await prisma.user.create({
        data: { username: `${stamp}_owner`, passwordHash: "x" },
      });
      ownerId = owner.id;
      const member = await prisma.user.create({
        data: {
          username: `${stamp}_member`,
          passwordHash: "x",
          timeZone: "America/Denver",
        },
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
      const membership = await prisma.membership.findUniqueOrThrow({
        where: {
          workspaceId_userId: { workspaceId, userId: member.id },
        },
      });
      memberMembershipId = membership.id;
      const role = await prisma.workspaceRole.create({
        data: { workspaceId, name: `${stamp}-insiders` },
      });
      hiddenFolderId = (
        await prisma.folder.create({
          data: {
            workspaceId,
            name: `${stamp}-hidden`,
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
        })
      ).id;
      openFolderId = (
        await prisma.folder.create({
          data: { workspaceId, name: `${stamp}-open` },
        })
      ).id;
      const due = new Date();
      due.setUTCDate(due.getUTCDate() + 1);
      hiddenTaskId = (
        await prisma.task.create({
          data: {
            workspaceId,
            folderId: hiddenFolderId,
            name: `${stamp}-secret-payroll`,
            createdById: owner.id,
            assigneeId: member.id,
            status: "CLAIMED",
            dueDate: due,
          },
        })
      ).id;
      openTaskId = (
        await prisma.task.create({
          data: {
            workspaceId,
            folderId: openFolderId,
            name: `${stamp}-open-payroll`,
            createdById: owner.id,
            assigneeId: member.id,
            status: "CLAIMED",
            dueDate: due,
          },
        })
      ).id;
      await prisma.task.update({
        where: { id: hiddenTaskId },
        data: { description: "touch-hidden-latest" },
      });
      await prisma.notification.create({
        data: {
          userId: member.id,
          type: "TASK_UPDATED",
          title: `${stamp}-secret-payroll`,
          body: "hidden body",
          meta: JSON.stringify({ taskId: hiddenTaskId, folderId: hiddenFolderId }),
        },
      });
    });

    after(async () => {
      sessionToken = "";
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      await prisma.notification.deleteMany({
        where: { userId: { in: [ownerId, memberId].filter(Boolean) } },
      });
      if (ownerId || memberId) {
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, memberId].filter(Boolean) } },
        });
      }
    });

    it("keeps hidden tasks off calendar, digest, deadlines, search, pulse, and detail", async () => {
      sessionToken = memberToken;
      const access = await loadMembershipFolderAccess({
        workspaceId,
        membershipId: memberMembershipId,
        membershipRole: "MEMBER",
      });
      assert.equal(access.accessibleFolderIds.has(hiddenFolderId), false);
      assert.equal(access.accessibleFolderIds.has(openFolderId), true);

      const calendar = await loadCalendarTasks({
        userId: memberId,
        memberships: [
          {
            id: memberMembershipId,
            workspaceId,
            role: "MEMBER",
            workspace: {
              archivedAt: null,
              archiveVisibility: null,
              archiveVisibilityRoles: null,
              archiveVisibilityUserIds: null,
            },
          },
        ],
        workspaceIds: [workspaceId],
        scope: "workspace",
      });
      assert.equal(
        calendar.some((task) => task.id === hiddenTaskId),
        false,
      );
      assert.equal(
        calendar.some((task) => task.id === openTaskId),
        true,
      );

      const digest = await buildWeeklyDigest(memberId);
      const digestIds = [
        ...(digest?.overdue ?? []),
        ...(digest?.dueSoon ?? []),
        ...(digest?.inReview ?? []),
        ...(digest?.claimedOpen ?? []),
      ].map((row) => row.id);
      assert.equal(digestIds.includes(hiddenTaskId), false);
      assert.equal(digestIds.includes(openTaskId), true);

      await syncDeadlineNotifications(memberId);
      const deadlineNotes = await prisma.notification.findMany({
        where: { userId: memberId, type: "DEADLINE_SOON" },
      });
      assert.equal(
        deadlineNotes.some((note) =>
          String(note.meta ?? "").includes(hiddenTaskId),
        ),
        false,
      );

      const visibleTasks = await prisma.task.findMany({
        where: {
          workspaceId,
          deletedAt: null,
          folderId: { in: [...access.accessibleFolderIds] },
        },
        include: { folder: { select: { name: true } } },
      });
      const searchable = visibleTasks.filter(
        (task) =>
          searchTaskRelevance("payroll", {
            name: task.name,
            description: task.description,
            folder: { name: task.folder.name },
            tags: [],
          }) > 0,
      );
      assert.equal(
        searchable.some((task) => task.id === hiddenTaskId),
        false,
      );
      assert.equal(
        searchable.some((task) => task.id === openTaskId),
        true,
      );

      const { GET } = await import("../app/api/pulse/route");
      const pulse = await GET();
      const pulseBody = (await pulse.json()) as { stamp?: string };
      const hiddenTask = await prisma.task.findUniqueOrThrow({
        where: { id: hiddenTaskId },
      });
      assert.equal(
        String(pulseBody.stamp ?? "").includes(hiddenTask.id),
        false,
      );

      const { loadTaskDetailAction } = await import("../app/actions/task-detail");
      const detail = await loadTaskDetailAction(hiddenTaskId);
      assert.equal(detail.ok, false);
      assert.equal(JSON.stringify(detail).includes(`${stamp}-secret-payroll`), false);

      const note = await prisma.notification.findFirstOrThrow({
        where: { userId: memberId, type: "TASK_UPDATED" },
      });
      const meta = JSON.parse(String(note.meta ?? "{}")) as {
        taskId?: string;
      };
      assert.equal(
        notificationNeedsTaskCopyCheck({
          type: note.type,
          taskId: meta.taskId,
        }),
        true,
      );
      assert.equal(
        notificationShowsTaskCopy({
          taskId: meta.taskId,
          task: { deletedAt: null, folderId: hiddenFolderId },
          canSeeFolder: access.accessibleFolderIds.has(hiddenFolderId),
        }),
        false,
      );
      assert.equal(
        notificationShowsTaskCopy({
          taskId: undefined,
          task: null,
          canSeeFolder: true,
        }),
        false,
      );
    });
  },
);
