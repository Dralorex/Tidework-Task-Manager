import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDateOnly, parseDateOnly } from "./calendar-date";
import {
  calendarTaskDayKey,
  calendarTaskHref,
  calendarTaskSourceLabel,
  canMoveCalendarTask,
  taskInPersonalCalendarScope,
  taskVisibleOnCalendar,
} from "./calendar-task-display";
import { canEditTask, type FolderAccessRow } from "./folder-permissions";

describe("calendar tasks", () => {
  it("keeps a Denver due date on the entered calendar day", () => {
    const stored = parseDateOnly("2026-12-21");
    assert.ok(stored);
    assert.equal(calendarTaskDayKey(stored), "2026-12-21");
    assert.equal(formatDateOnly(stored), "Dec 21, 2026");

    const legacyMidnight = new Date("2026-12-21T00:00:00.000Z");
    assert.equal(calendarTaskDayKey(legacyMidnight), "2026-12-21");
  });

  it("links a dated task to the task itself", () => {
    assert.equal(
      calendarTaskHref({
        id: "task_1",
        workspaceId: "ws_1",
        folderId: "folder_1",
      }),
      "/app/w/ws_1?folder=folder_1&task=task_1",
    );
  });

  it("hides a task whose folder the viewer cannot open", () => {
    const accessible = new Set(["open"]);
    assert.equal(
      taskVisibleOnCalendar({
        folderId: "open",
        accessibleFolderIds: accessible,
      }),
      true,
    );
    assert.equal(
      taskVisibleOnCalendar({
        folderId: "secret",
        accessibleFolderIds: accessible,
      }),
      false,
    );
  });

  it("keeps personal calendar tasks to the viewer's claimed or assigned work", () => {
    assert.equal(
      taskInPersonalCalendarScope({ assigneeId: "me", userId: "me" }),
      true,
    );
    assert.equal(
      taskInPersonalCalendarScope({ assigneeId: "other", userId: "me" }),
      false,
    );
    assert.equal(
      taskInPersonalCalendarScope({ assigneeId: null, userId: "me" }),
      false,
    );
  });

  it("lets claim members and view-only creators move, and blocks view-only assignees", () => {
    const folder: FolderAccessRow = {
      id: "view",
      parentId: null,
      name: "View",
      requiredRoleIds: ["view-role"],
      grants: [
        {
          roleId: "view-role",
          canView: true,
          canClaim: false,
          canReview: false,
          canAdmin: false,
        },
        {
          roleId: "claim-role",
          canView: true,
          canClaim: true,
          canReview: false,
          canAdmin: false,
        },
      ],
      hideFromUnauthorized: true,
      alwaysVisible: false,
      alwaysAccessible: false,
      roleHidesFolder: false,
    };
    const byId = new Map([[folder.id, folder]]);
    assert.equal(
      canMoveCalendarTask({
        canEdit: canEditTask("view", byId, new Set(["view-role"]), {
          membershipRole: "MEMBER",
          userId: "assignee",
          createdById: "other",
        }),
      }),
      false,
    );
    assert.equal(
      canMoveCalendarTask({
        canEdit: canEditTask("view", byId, new Set(["claim-role"]), {
          membershipRole: "MEMBER",
          userId: "claimer",
          createdById: "other",
        }),
      }),
      true,
    );
    assert.equal(
      canMoveCalendarTask({
        canEdit: canEditTask("view", byId, new Set(["view-role"]), {
          membershipRole: "MEMBER",
          userId: "creator",
          createdById: "creator",
        }),
      }),
      true,
    );
  });

  it("labels an unclaimed dated task without requiring a claim", () => {
    assert.equal(
      calendarTaskSourceLabel({
        workspaceName: "Audit Workspace",
        folderName: "General",
        assigneeLabel: null,
        status: "OPEN",
      }),
      "Audit Workspace · General",
    );
  });
});
