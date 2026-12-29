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

  it("stays saved and locked when the page refresh fails after a save", async () => {
    const { InlineActionForm } = await import("../app/components/forms");
    let saves = 0;
    const view = await mount(
      createElement(InlineActionForm, {
        action: async () => {
          saves += 1;
          return { ok: true as const };
        },
        submitLabel: "Add",
        onSuccess: () => {
          throw new Error("refresh failed");
        },
        children: createElement("input", { name: "name" }),
      }),
    );
    try {
      await view.click("Add");
      await view.until(() => view.text().includes("Saved. Reload"));
      await view.click("Add");
      assert.equal(saves, 1);
      assert.doesNotMatch(view.text(), /Something went wrong/);
      assert.equal(view.host.querySelector("button")!.disabled, true);
    } finally {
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
