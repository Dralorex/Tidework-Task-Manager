import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { dateOnlyKey, parseDateOnly } from "./calendar-date";
import { digestDueBucket } from "./digest-days";
import { form, makeUser, mockNext, mount, pageText, router, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `p16_${Date.now()}`;
const day = (offset: number) =>
  dateOnlyKey(new Date(Date.now() + offset * 86_400_000));

/** The first element of this component type anywhere in a server page's tree. */
function findElement(node: unknown, type: unknown): { props: Record<string, unknown> } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const element = node as { type: unknown; props: Record<string, unknown> };
  if (element.type === type) return element;
  for (const value of Object.values(element.props)) {
    const hit = findElement(value, type);
    if (hit) return hit;
  }
  return null;
}

describe("prompt 16 calendar, digest, alerts, and search", { skip: skipDb }, async () => {
  const { createElement } = await import("react");
  const { prisma } = await import("./db");
  let owner: Awaited<ReturnType<typeof makeUser>>;
  let peer: Awaited<ReturnType<typeof makeUser>>;
  let workspaceId = "";
  let folderId = "";

  before(async () => {
    owner = await makeUser(stamp);
    peer = await makeUser(`${stamp}_peer`);
    await prisma.user.update({ where: { id: owner.id }, data: { timeZone: "UTC" } });
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: peer.id, role: "MEMBER" },
          ],
        },
      },
    });
    workspaceId = workspace.id;
    folderId = (await prisma.folder.create({ data: { workspaceId, name: "Work" } })).id;
    session.token = owner.token;
  });

  after(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, peer.id] } } });
    await prisma.$disconnect();
  });

  it("keeps month day clicks on the calendar and adds week, day, and agenda", async () => {
    const { CalendarBoard } = await import("../app/components/calendar-board");
    const today = day(0);
    const view = await mount(
      createElement(CalendarBoard, {
        events: [
          {
            id: "e1",
            recordId: "e1",
            kind: "personal",
            title: "Stocktake",
            description: "",
            date: `${today}T00:00:00.000Z`,
            allDay: false,
            startAt: `${today}T09:00:00.000Z`,
            endAt: `${today}T10:00:00.000Z`,
            sourceLabel: "You",
          },
        ],
        initialScope: "personal",
        initialView: "month",
        selectedWorkspaceId: null,
        showBirthdays: false,
        workspaces: [],
        timeZone: "UTC",
      }),
    );
    try {
      for (const name of ["month", "week", "day", "agenda"]) view.button(name);
      assert.match(view.text(), /Task due dates/);
      assert.match(view.text(), /Personal shows your events/);
      // The chip on a timed event leads with its start time.
      assert.match(
        view.host.querySelector('[data-event-id="e1"]')!.textContent!,
        /^0?9:00.*Stocktake$/,
      );

      const before = router.pushes.length;
      await view.open(`[data-day="${today}"]`);
      view.button("Open day");
      assert.equal(router.pushes.length, before, "a day click must not navigate away");

      // Space on a focused day must not also scroll the page.
      const cell = view.host.querySelector(`[data-day="${today}"]`)!;
      const space = new window.KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
      });
      const { act } = await import("react");
      await act(async () => void cell.dispatchEvent(space));
      assert.equal(space.defaultPrevented, true);

      for (const name of ["week", "day", "agenda"]) {
        await view.click(name);
        assert.match(router.pushes.at(-1)!, new RegExp(`view=${name}`));
      }

      // An end time before the start time is called out as running overnight.
      await view.open('input[name="allDay"] ~ label input, details form input[type="checkbox"]');
      await view.type('input[name="startTime"]', "22:00");
      await view.type('input[name="endTime"]', "02:00");
      assert.match(view.text(), /This event ends the next day/);
    } finally {
      await view.unmount();
    }
  });

  it("stores overnight, multi-day, and repeating events", async () => {
    const { createPersonalEventAction, moveCalendarItemAction } = await import(
      "../app/actions/calendar"
    );
    const create = async (fields: Record<string, string>) => {
      const result = await createPersonalEventAction(null, form(fields));
      assert.deepEqual(result, { ok: true });
      return prisma.personalCalendarEvent.findFirstOrThrow({
        where: { userId: owner.id, title: fields.title },
      });
    };

    const overnight = await create({
      title: "Night shift",
      date: "2026-12-10",
      allDay: "false",
      startTime: "22:00",
      endTime: "02:00",
    });
    assert.equal(overnight.startAt!.toISOString(), "2026-12-10T22:00:00.000Z");
    assert.equal(overnight.endAt!.toISOString(), "2026-12-11T02:00:00.000Z");

    const trip = await create({
      title: "Trip",
      date: "2026-12-14",
      endDate: "2026-12-16",
      allDay: "true",
    });
    assert.equal(dateOnlyKey(trip.endDate!), "2026-12-16");

    const weekly = await create({
      title: "Standup",
      date: "2026-12-07",
      allDay: "true",
      recurrenceCadence: "weekly",
      recurrenceUntil: "2026-12-28",
    });
    assert.equal(weekly.recurrenceCadence, "weekly");
    assert.equal(dateOnlyKey(weekly.recurrenceUntil!), "2026-12-28");

    // Moving a multi-day event keeps its length.
    assert.deepEqual(await moveCalendarItemAction("personal", trip.id, "2026-12-21"), {
      ok: true,
    });
    const moved = await prisma.personalCalendarEvent.findUniqueOrThrow({
      where: { id: trip.id },
    });
    assert.equal(dateOnlyKey(moved.date), "2026-12-21");
    assert.equal(dateOnlyKey(moved.endDate!), "2026-12-23");
  });

  it("counts visible overdue work and claimed tasks on the digest", async () => {
    const { buildWeeklyDigest } = await import("./weekly-digest");
    const task = (name: string, data: Record<string, unknown>) =>
      prisma.task.create({
        data: { workspaceId, folderId, name, createdById: owner.id, ...data },
      });
    await task("Peer overdue", {
      dueDate: parseDateOnly(day(-3)),
      status: "CLAIMED",
      assigneeId: peer.id,
    });
    await task("Finished late", { dueDate: parseDateOnly(day(-3)), status: "DONE" });
    await task("My claim", {
      dueDate: parseDateOnly(day(2)),
      status: "CLAIMED",
      assigneeId: owner.id,
    });
    const digest = (await buildWeeklyDigest(owner.id))!;
    const names = (lines: { name: string }[]) => lines.map((line) => line.name);
    assert.deepEqual(names(digest.overdue), ["Peer overdue"]);
    assert.deepEqual(names(digest.dueSoon), ["My claim"]);
    assert.deepEqual(names(digest.claimedOpen), ["My claim"]);
    assert.equal(
      digestDueBucket(parseDateOnly("2026-12-20"), "OPEN", "2026-12-21", "2026-12-28"),
      "overdue",
    );
    assert.equal(
      digestDueBucket(parseDateOnly("2026-12-22"), "CLAIMED", "2026-12-21", "2026-12-28"),
      "dueSoon",
    );
  });

  it("adds mark all read and searches notes plus checklist", async () => {
    const { default: NotificationsPage } = await import("../app/app/notifications/page");
    const { MarkAllReadButton } = await import("../app/components/mark-all-read-button");
    const note = await prisma.notification.create({
      data: { userId: owner.id, type: "TASK_APPROVED", title: "Approved", body: "Done" },
    });
    const button = findElement(await NotificationsPage(), MarkAllReadButton);
    assert.equal(button?.props.hasUnread, true);
    const view = await mount(createElement(MarkAllReadButton, { hasUnread: true }));
    try {
      await view.click("Mark all read");
      await view.until(() => view.text() === "All read");
      const saved = await prisma.notification.findUniqueOrThrow({ where: { id: note.id } });
      assert.equal(saved.read, true);
    } finally {
      await view.unmount();
    }

    const { default: WorkspacePage } = await import("../app/app/w/[workspaceId]/page");
    const { WorkspaceTaskList } = await import("../app/components/workspace-task-list");
    await prisma.task.create({
      data: {
        workspaceId,
        folderId,
        name: "Alpha",
        createdById: owner.id,
        checklistItems: { create: { label: "descale the kettle" } },
      },
    });
    await prisma.task.create({
      data: {
        workspaceId,
        folderId,
        name: "Bravo",
        createdById: owner.id,
        completionComment: "replaced the gasket",
      },
    });
    const search = async (q: string) => {
      const tree = await WorkspacePage({
        params: Promise.resolve({ workspaceId }),
        searchParams: Promise.resolve({ q }),
      });
      const list = findElement(tree, WorkspaceTaskList)!;
      return {
        names: (list.props.tasks as { name: string }[]).map((task) => task.name),
        text: pageText(tree),
      };
    };
    const byChecklist = await search("kettle");
    assert.deepEqual(byChecklist.names, ["Alpha"]);
    assert.match(byChecklist.text, /Search name, notes, checklist/);
    assert.deepEqual((await search("gasket")).names, ["Bravo"]);
  });
});
