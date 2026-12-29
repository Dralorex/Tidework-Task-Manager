import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, mount, router, session } from "./test-support/server";

mockNext();

// The chat send is held open so the in-flight screen can be looked at.
let finishSend: (result: unknown) => void = () => {};
mock.module("@/app/actions/social", {
  namedExports: {
    sendMessageAction: () => new Promise((resolve) => (finishSend = resolve)),
    setTypingAction: async () => {},
    clearTypingAction: async () => {},
    setChatNotifyModeAction: async () => ({ ok: true }),
  },
});

const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `staleui_${Date.now()}`;

describe("stale UI", { skip: skipDb }, async () => {
  const { createElement, Fragment } = await import("react");
  const { prisma } = await import("./db");
  let owner: Awaited<ReturnType<typeof makeUser>>;
  let workspaceId = "";
  let folderId = "";
  const others: string[] = [];

  before(async () => {
    owner = await makeUser(stamp);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: { create: { userId: owner.id, role: "OWNER" } },
      },
    });
    workspaceId = workspace.id;
    folderId = (await prisma.folder.create({ data: { workspaceId, name: "Work" } })).id;
    for (let i = 0; i < 4; i++) {
      const member = await makeUser(`${stamp}_${i}`);
      others.push(member.id);
      await prisma.membership.create({
        data: { workspaceId, userId: member.id, role: "MEMBER" },
      });
    }
    session.token = owner.token;
  });

  after(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, ...others] } } });
    await prisma.$disconnect();
  });

  it("updates a sent-back task without waiting for reload", async () => {
    const { WorkspaceTaskList } = await import("../app/components/workspace-task-list");
    const task = await prisma.task.create({
      data: {
        workspaceId,
        folderId,
        name: "Waiting on review",
        createdById: owner.id,
        assigneeId: owner.id,
        status: "IN_REVIEW",
      },
    });
    // The task prop never changes here, so only the live update can move it.
    const view = await mount(
      createElement(WorkspaceTaskList, {
        workspaceId,
        userId: owner.id,
        canEdit: true,
        isRoot: false,
        reviewOnly: true,
        reviewEmptyHref: "/app",
        completeRole: "OWNER",
        tasks: [
          {
            ...task,
            assignee: null,
            lastUnclaimedBy: null,
            lastSentBackBy: null,
            folder: { id: folderId, name: "Work" },
            tags: [],
            checklistItems: [],
            activities: [],
            detailsLoaded: true,
            canAdminFolder: true,
            canEditTask: true,
            canReviewFolder: true,
          },
        ],
      }),
    );
    try {
      assert.match(view.text(), /Waiting on review/);
      const refreshes = router.refreshes;
      // Open the row the way a person does, by its heading.
      await view.open("h3");
      await view.click("Send back");
      await view.type('input[placeholder^="Missing details"]', "Needs a photo");
      await view.click("Confirm send back");
      await view.until(() => !view.text().includes("Waiting on review"));
      assert.ok(router.refreshes > refreshes);
      const saved = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(saved.status, "CLAIMED");
      assert.equal(saved.lastSendBackReason, "Needs a photo");
    } finally {
      await view.unmount();
    }
  });

  it("disables Checkout and drops the stale total when seats are invalid", async () => {
    const { WorkspaceBillingEditor } = await import(
      "../app/components/workspace-billing-editor"
    );
    const view = await mount(
      createElement(WorkspaceBillingEditor, {
        workspaceId,
        currentPlan: "TEAM",
        currentSeats: 10,
        memberCount: 5,
        country: "US",
        region: "UT",
        periodEnd: null,
        pendingNote: null,
        comped: false,
        codeApplied: false,
        locationDetected: false,
        taxUse: "personal",
      }),
    );
    const seats = 'input[type="number"]';
    try {
      await view.until(() => view.text().includes("Due today"));
      assert.equal(view.button("Checkout").disabled, false);
      for (const [value, message] of [
        ["0", "Enter at least 1 seat."],
        ["4", "Seats must cover the 5 people already in this workspace."],
        ["26", "Team allows up to 25 seats."],
      ]) {
        await view.type(seats, value!);
        assert.match(view.text(), new RegExp(message!.replace(".", "\\.")));
        assert.equal(view.button("Checkout").disabled, true);
        assert.doesNotMatch(view.text(), /Due today\$|Next renewal/);
      }
    } finally {
      await view.unmount();
    }
  });

  it("says a subscription change lands on the next invoice, and only a first checkout is due today", async () => {
    const { WorkspaceBillingEditor } = await import(
      "../app/components/workspace-billing-editor"
    );
    session.token = owner.token;
    for (const subscription of [null, `${stamp}-sub`]) {
      await prisma.workspaceBilling.update({
        where: { workspaceId },
        data: { stripeSubscriptionId: subscription },
      });
      const view = await mount(
        createElement(WorkspaceBillingEditor, {
          workspaceId,
          currentPlan: "TEAM",
          currentSeats: 10,
          memberCount: 5,
          country: "US",
          region: "UT",
          periodEnd: null,
          pendingNote: null,
          comped: false,
          codeApplied: false,
          locationDetected: false,
          taxUse: "personal",
        }),
      );
      try {
        await view.until(() => view.text().includes("Next renewal$"));
        if (subscription) {
          assert.match(view.text(), /Prorated, on your next invoice/);
          assert.doesNotMatch(view.text(), /Due today/);
        } else {
          assert.match(view.text(), /Due today/);
          assert.doesNotMatch(view.text(), /next invoice/);
        }
      } finally {
        await view.unmount();
      }
    }
    await prisma.workspaceBilling.update({
      where: { workspaceId },
      data: { stripeSubscriptionId: null },
    });
  });

  it("refuses a short seat count on the server instead of raising it", async () => {
    const { applyWorkspaceBillingAction } = await import("../app/actions/billing");
    // Five people: a request for 3 seats must not be silently billed as 5.
    const result = await applyWorkspaceBillingAction(
      null,
      form({ workspaceId, plan: "TEAM", seats: "3" }),
    );
    assert.deepEqual(result, {
      ok: false,
      error: "Seats must cover the 5 people already in this workspace.",
    });
  });

  it("keeps typed values when a save fails and shows a toast when it works", async () => {
    const { InlineActionForm } = await import("../app/components/forms");
    const { AppToastHost } = await import("../app/components/app-toast");
    let ok = false;
    const view = await mount(
      createElement(
        Fragment,
        null,
        createElement(AppToastHost),
        createElement(InlineActionForm, {
          action: async () =>
            ok ? { ok: true as const } : { ok: false as const, error: "Name taken." },
          submitLabel: "Add",
          successMessage: "Folder added.",
          children: createElement("input", { name: "name" }),
        }),
      ),
    );
    const value = () => view.host.querySelector("input")!.value;
    try {
      await view.type('input[name="name"]', "Kitchen");
      await view.click("Add");
      await view.until(() => view.text().includes("Name taken."));
      assert.equal(value(), "Kitchen");
      ok = true;
      await view.click("Add");
      await view.until(() => view.text().includes("Folder added."));
      assert.doesNotMatch(view.text(), /Name taken/);
    } finally {
      await view.unmount();
    }
  });

  for (const successMessage of [undefined, "Tag added."]) {
    it(`stays usable after a failed refresh, with one signal (${successMessage ? "toast" : "note"})`, async () => {
      const { InlineActionForm } = await import("../app/components/forms");
      const { AppToastHost } = await import("../app/components/app-toast");
      const { addPublicTagAction } = await import("../app/actions/tasks");
      const task = await prisma.task.create({
        data: { workspaceId, folderId, name: "Refresh fails", createdById: owner.id },
      });
      const name = `reuse-${successMessage ? "toast" : "note"}`;
      let calls = 0;
      let refreshFails = true;
      const view = await mount(
        createElement(
          Fragment,
          null,
          createElement(AppToastHost),
          createElement(InlineActionForm, {
            action: async (prev, data) => {
              calls += 1;
              data.set("workspaceId", workspaceId);
              data.set("taskId", task.id);
              data.set("name", name);
              return addPublicTagAction(prev, data);
            },
            submitLabel: "Add",
            successMessage,
            onSuccess: () => {
              if (refreshFails) throw new Error("refresh failed");
            },
            children: null,
          }),
        ),
      );
      const links = () => prisma.taskTag.count({ where: { taskId: task.id } });
      const shown = () => ({
        note: view.text().split("Saved. Reload").length - 1,
        toast: successMessage ? view.text().split(successMessage).length - 1 : 0,
        saved: (view.text().match(/Saved\.(?! Reload)/g) ?? []).length,
      });
      const enabled = () => !view.host.querySelector("button")!.disabled;
      try {
        session.token = owner.token;
        await view.click("Add");
        await view.until(async () => (await links()) === 1 && enabled());
        assert.deepEqual(shown(), {
          note: successMessage ? 0 : 1,
          toast: successMessage ? 1 : 0,
          saved: 0,
        });
        assert.doesNotMatch(view.text(), /Something went wrong/);

        refreshFails = false;
        await view.click("Add");
        await view.until(() => calls === 2 && enabled());
        assert.equal(await links(), 1);
        assert.doesNotMatch(view.text(), /Saved\. Reload|Something went wrong/);
      } finally {
        await view.unmount();
      }
    });
  }

  it("does not call a saved rename failed when the refresh fails", async () => {
    const { FolderActions } = await import("../app/components/folder-actions");
    const folder = await prisma.folder.create({ data: { workspaceId, name: "Before" } });
    const alerts: string[] = [];
    globalThis.alert = (message: string) => void alerts.push(message);
    const view = await mount(
      createElement(FolderActions, {
        workspaceId,
        folderId: folder.id,
        folderName: "Before",
        // The page passes these; fresh default arrays would re-render forever.
        workspaceRoles: [],
        requiredRoleIds: [],
        moveOptions: [],
      }),
    );
    try {
      session.token = owner.token;
      router.failRefresh = true;
      await view.click("Folder options");
      await view.click("Rename");
      await view.type("form input", "After");
      await view.click("Save");
      await view.until(() => alerts.length > 0);
      assert.deepEqual(alerts, ["Saved. Reload if the page does not update."]);
      const stored = await prisma.folder.findUniqueOrThrow({ where: { id: folder.id } });
      assert.equal(stored.name, "After");
    } finally {
      router.failRefresh = false;
      await view.unmount();
    }
  });

  /** Catches what React would hand to Next's redirect boundary. */
  async function catching(child: import("react").ReactElement) {
    const { Component } = await import("react");
    const caught: unknown[] = [];
    class Boundary extends Component<{ children: import("react").ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error: unknown) {
        caught.push(error);
      }
      render() {
        return this.state.failed ? "redirected" : this.props.children;
      }
    }
    return { caught, tree: createElement(Boundary, null, child) };
  }

  const folderActions = async (folder: { id: string; name: string }, moveTo: string[] = []) => {
    const { FolderActions } = await import("../app/components/folder-actions");
    const rows = await prisma.folder.findMany({ where: { id: { in: moveTo } } });
    return createElement(FolderActions, {
      workspaceId,
      folderId: folder.id,
      folderName: folder.name,
      workspaceRoles: [],
      requiredRoleIds: [],
      moveOptions: [
        { id: null, label: "Top level" },
        ...rows.map((row) => ({ id: row.id, label: row.name })),
      ],
    });
  };

  async function watchingAlerts(run: (alerts: string[]) => Promise<void>) {
    const alerts: string[] = [];
    const original = globalThis.alert;
    globalThis.alert = (message: string) => void alerts.push(message);
    try {
      await run(alerts);
    } finally {
      router.failRefresh = false;
      router.redirectRefresh = false;
      globalThis.alert = original;
    }
  }

  it("keeps the saved name after a failed refresh, through reopen, cancel and resubmit", async () => {
    const folder = await prisma.folder.create({ data: { workspaceId, name: "Old name" } });
    const view = await mount(await folderActions(folder));
    const input = () => view.host.querySelector<HTMLInputElement>("form input")!;
    const reopen = async () => {
      await view.click("Folder options");
      await view.click("Rename");
    };
    await watchingAlerts(async (alerts) => {
      try {
        session.token = owner.token;
        router.failRefresh = true;
        await reopen();
        await view.type("form input", "New name");
        await view.click("Save");
        await view.until(() => alerts.length === 1);
        await reopen();
        assert.equal(input().value, "New name");
        await view.type("form input", "Discarded");
        await view.click("Cancel");
        await reopen();
        assert.equal(input().value, "New name");
        await view.type("form input", "Newer name");
        await view.click("Save");
        await view.until(() => alerts.length === 2);
        assert.deepEqual(alerts, Array(2).fill("Saved. Reload if the page does not update."));
        const rows = await prisma.folder.findMany({ where: { id: folder.id } });
        assert.deepEqual(rows.map((row) => row.name), ["Newer name"]);
      } finally {
        await view.unmount();
      }
    });
  });

  it("shows the saved destination after a failed refresh, and can move again", async () => {
    const folder = await prisma.folder.create({ data: { workspaceId, name: "Mover" } });
    const target = await prisma.folder.create({ data: { workspaceId, name: "Target" } });
    const view = await mount(await folderActions(folder, [target.id]));
    const select = () => document.body.querySelector<HTMLSelectElement>("select")!;
    const choose = async (value: string) => {
      const { act } = await import("react");
      await act(async () => {
        select().value = value;
        select().dispatchEvent(new window.Event("change", { bubbles: true }));
      });
    };
    const reopen = async () => {
      await view.click("Folder options");
      await view.click("Move…");
    };
    const parent = async () =>
      (await prisma.folder.findUniqueOrThrow({ where: { id: folder.id } })).parentId;
    await watchingAlerts(async (alerts) => {
      try {
        session.token = owner.token;
        router.failRefresh = true;
        await reopen();
        await choose(target.id);
        await view.click("Move");
        await view.until(() => alerts.length === 1);
        assert.equal(await parent(), target.id);
        await reopen();
        assert.equal(select().value, target.id, "not the stale destination");
        await choose("");
        await view.click("Move");
        await view.until(() => alerts.length === 2);
        assert.equal(await parent(), null);
        assert.deepEqual(alerts, Array(2).fill("Saved. Reload if the page does not update."));
      } finally {
        await view.unmount();
      }
    });
  });

  it("leaves a redirect to Next instead of reporting a failed rename", async () => {
    const folder = await prisma.folder.create({ data: { workspaceId, name: "Signed out" } });
    const { caught, tree } = await catching(await folderActions(folder));
    const view = await mount(tree);
    await watchingAlerts(async (alerts) => {
      try {
        session.token = owner.token;
        router.redirectRefresh = true;
        await view.click("Folder options");
        await view.click("Rename");
        await view.type("form input", "Renamed");
        await view.click("Save");
        await view.until(() => caught.length > 0);
        assert.match(String((caught[0] as { digest?: string }).digest), /^NEXT_REDIRECT/);
        assert.equal(caught.length, 1);
        assert.deepEqual(alerts, []);
      } finally {
        await view.unmount();
      }
    });
  });

  const calendar = async (events: unknown[], workspaces: unknown[] = []) => {
    const { CalendarBoard } = await import("../app/components/calendar-board");
    return createElement(CalendarBoard, {
      events: [],
      hiddenEvents: events as never,
      initialScope: "personal",
      initialView: "month",
      selectedWorkspaceId: null,
      showBirthdays: false,
      workspaces: workspaces as never,
      timeZone: "UTC",
    });
  };
  const signals = (text: string) => text.split("Saved. Reload").length - 1;

  it("keeps a calendar quick action usable after a failed refresh, writing once", async () => {
    session.token = owner.token;
    const row = await prisma.personalCalendarEvent.create({
      data: {
        userId: owner.id,
        title: "Tucked away",
        hidden: true,
        date: new Date("2027-03-02T12:00:00Z"),
      },
    });
    const view = await mount(
      await calendar([
        {
          id: row.id,
          recordId: row.id,
          kind: "personal",
          title: row.title,
          description: "",
          date: "2027-03-02",
          allDay: true,
          startAt: null,
          endAt: null,
          sourceLabel: "Personal",
        },
      ]),
    );
    const read = () => prisma.personalCalendarEvent.findUniqueOrThrow({ where: { id: row.id } });
    const idle = () => !(view.button("Unhide") as HTMLButtonElement).disabled;
    try {
      router.failRefresh = true;
      await view.click("Unhide");
      await view.until(async () => signals(view.text()) === 1 && idle());
      const written = await read();
      assert.equal(written.hidden, false);
      await view.click("Unhide");
      await view.until(idle);
      assert.equal(signals(view.text()), 1);
      assert.equal((await read()).updatedAt.getTime(), written.updatedAt.getTime());
      router.failRefresh = false;
      await view.click("Unhide");
      await view.until(async () => signals(view.text()) === 0 && idle());
      assert.doesNotMatch(view.text(), /Something went wrong|Event not found/);
    } finally {
      router.failRefresh = false;
      await prisma.personalCalendarEvent.deleteMany({ where: { id: row.id } });
      await view.unmount();
    }
  });

  it("keeps the calendar filters usable after a failed refresh", async () => {
    session.token = owner.token;
    const view = await mount(
      await calendar([], [{ id: workspaceId, name: "Filtered", filterEnabled: true }]),
    );
    const boxes = () =>
      [...view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const toggle = async (index: number) => {
      const { act } = await import("react");
      await act(async () => boxes()[index]!.click());
    };
    const filter = () =>
      prisma.calendarWorkspaceFilter.findUnique({
        where: { userId_workspaceId: { userId: owner.id, workspaceId } },
      });
    const birthdays = async () =>
      (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).showBirthdaysOnCalendar;
    try {
      router.failRefresh = true;
      for (const [index, check] of [
        [0, async () => (await filter())?.enabled === false],
        [1, async () => (await birthdays()) === true],
        [0, async () => (await filter())?.enabled === true],
      ] as const) {
        await toggle(index);
        await view.until(async () => (await check()) && signals(view.text()) === 1 && !boxes()[index]!.disabled);
      }
      assert.doesNotMatch(view.text(), /Could not save|Something went wrong/);
      assert.equal(await prisma.calendarWorkspaceFilter.count({ where: { userId: owner.id } }), 1);
    } finally {
      router.failRefresh = false;
      await prisma.calendarWorkspaceFilter.deleteMany({ where: { userId: owner.id } });
      await view.unmount();
    }
  });

  it("keeps the calendar event form usable after a failed refresh", async () => {
    const { CalendarBoard } = await import("../app/components/calendar-board");
    session.token = owner.token;
    const view = await mount(
      createElement(CalendarBoard, {
        events: [],
        initialScope: "personal",
        initialView: "month",
        selectedWorkspaceId: null,
        showBirthdays: false,
        workspaces: [],
        timeZone: "UTC",
      }),
    );
    const count = (title: string) =>
      prisma.personalCalendarEvent.count({ where: { userId: owner.id, title } });
    const enabled = () =>
      ![...view.host.querySelectorAll("button")].some((b) => b.textContent === "Working…");
    const add = async (title: string) => {
      await view.type('input[name="title"]', title);
      await view.type('input[name="date"]', "2027-03-01");
      await view.click("Add event");
      await view.until(async () => (await count(title)) > 0 && enabled());
    };
    try {
      router.failRefresh = true;
      await add(`${stamp} first`);
      assert.equal(view.text().split("Saved. Reload").length - 1, 1);
      assert.doesNotMatch(view.text(), /Something went wrong/);
      router.failRefresh = false;
      await add(`${stamp} second`);
      assert.equal(await count(`${stamp} first`), 1);
      assert.equal(await count(`${stamp} second`), 1);
      assert.doesNotMatch(view.text(), /Saved\. Reload/);
    } finally {
      router.failRefresh = false;
      await prisma.personalCalendarEvent.deleteMany({ where: { userId: owner.id } });
      await view.unmount();
    }
  });

  it("clears a sent message, restores a failed one, and marks the sender online", async () => {
    const { ChatComposer } = await import("../app/components/chat-composer");
    const { ChatPresenceStrip } = await import("../app/components/chat-presence");
    const { RealtimeProvider } = await import("../app/components/realtime-provider");
    const originalFetch = globalThis.fetch;
    // The presence poll reports the sender as away.
    globalThis.fetch = async () =>
      Response.json({
        presence: [{ userId: "me", username: "me", online: false, typing: false }],
      });
    const view = await mount(
      createElement(RealtimeProvider, {
        userId: "me",
        enabled: false,
        initialUnreadCount: 0,
        initialChatUnreadCount: 0,
        children: createElement(
          Fragment,
          null,
          createElement(ChatPresenceStrip, {
            groupId: "g1",
            memberUsernames: [{ userId: "me", username: "me" }],
          }),
          createElement(ChatComposer, {
            groupId: "g1",
            options: [],
            notifyMode: "ALL",
            currentUserId: "me",
            showTypingLine: false,
          }),
        ),
      }),
    );
    const box = () => view.host.querySelector("textarea")!.value;
    try {
      await view.until(() => !view.text().includes("1 online"));
      await view.type("textarea", "first try");
      await view.click("Send");
      assert.match(view.text(), /Sending…/);
      assert.match(view.text(), /1 online/);
      assert.equal(box(), "");
      finishSend({ ok: false, error: "Send failed." });
      await view.until(() => view.text().includes("Send failed."));
      assert.equal(box(), "first try");

      await view.click("Send");
      finishSend({
        ok: true,
        message: {
          id: "m1",
          body: "first try",
          createdAt: new Date().toISOString(),
          senderLabel: "You",
          senderId: "me",
        },
      });
      await view.until(() => !view.text().includes("Sending…"));
      assert.equal(box(), "");
      assert.doesNotMatch(view.text(), /Send failed/);
    } finally {
      await view.unmount();
      globalThis.fetch = originalFetch;
    }
  });
});
