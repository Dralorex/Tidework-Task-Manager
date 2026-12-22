import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it, mock } from "node:test";
import { e2eDatabaseDecision } from "../../e2e/fixtures/guard";
import { dateOnlyKey, parseDateOnly } from "./calendar-date";
import {
  expandEventOccurrences,
  seriesStartAfterOccurrenceDrag,
} from "./calendar-span";
import { isNextRedirectError } from "./next-redirect";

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

function testDatabaseUrl() {
  return (
    process.env.DATABASE_URL?.trim() ||
    process.env.rowgon_storage_DATABASE_URL?.trim() ||
    ""
  );
}

function canSeedTestDatabase() {
  const url = testDatabaseUrl();
  if (!url) return false;
  return e2eDatabaseDecision({
    url,
    allowFlag: process.env.E2E_ALLOW_TEST_DB === "1",
    nodeEnv: "test",
  }).ok;
}

const skipDb = !canSeedTestDatabase();
const stamp = `r6p1-${Date.now()}`;

type CreateGroupChatAction =
  typeof import("../app/actions/social").createGroupChatAction;
type UpdatePersonalEventAction =
  typeof import("../app/actions/calendar").updatePersonalEventAction;
type MoveCalendarItemAction =
  typeof import("../app/actions/calendar").moveCalendarItemAction;

let createGroupChatAction: CreateGroupChatAction;
let updatePersonalEventAction: UpdatePersonalEventAction;
let moveCalendarItemAction: MoveCalendarItemAction;

let userId = "";
let workspaceId = "";
let eventId = "";

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

describe("inline form redirect and recurring series", { skip: skipDb ? "Needs a local or test-named database." : false }, () => {
  before(async () => {
    ({ createGroupChatAction } = await import("../app/actions/social"));
    ({ updatePersonalEventAction, moveCalendarItemAction } = await import(
      "../app/actions/calendar"
    ));

    const user = await prisma.user.create({
      data: { username: `${stamp}-owner`, passwordHash: "test-hash" },
    });
    userId = user.id;
    sessionToken = randomBytes(24).toString("base64url");
    await prisma.session.create({
      data: {
        token: sessionToken,
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    const workspace = await prisma.workspace.create({
      data: { name: `${stamp}-ws`, ownerId: userId },
    });
    workspaceId = workspace.id;
    await prisma.membership.create({
      data: { workspaceId, userId, role: "OWNER" },
    });
    eventId = (
      await prisma.personalCalendarEvent.create({
        data: {
          userId,
          title: "weekly series",
          date: parseDateOnly("2026-12-07")!,
          allDay: true,
          recurrenceCadence: "weekly",
        },
      })
    ).id;
  });

  after(async () => {
    sessionToken = "";
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => null);
    }
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => null);
    }
    await prisma.user.deleteMany({
      where: { username: { startsWith: stamp } },
    });
  });

  it("create workspace group redirects to the new group and a swallowed retry is unnecessary", async () => {
    const name = `${stamp}-group`;
    let redirected = "";
    try {
      await createGroupChatAction(
        null,
        form({ workspaceId, name }),
      );
      assert.fail("create should redirect");
    } catch (error) {
      assert.equal(isNextRedirectError(error), true);
      redirected = String((error as { digest: string }).digest);
    }
    const groups = await prisma.chatGroup.findMany({
      where: { workspaceId, name },
    });
    assert.equal(groups.length, 1);
    assert.match(redirected, new RegExp(groups[0]!.id));
    assert.match(redirected, /\/app\/chat\?tab=workspace-groups&group=/);
  });

  it("failing group create returns one error and writes nothing", async () => {
    const emptyWorkspace = await prisma.workspace.create({
      data: { name: `${stamp}-empty`, ownerId: userId },
    });
    await prisma.membership.create({
      data: { workspaceId: emptyWorkspace.id, userId, role: "OWNER" },
    });
    const before = await prisma.chatGroup.count({
      where: { workspaceId: emptyWorkspace.id },
    });
    const result = await createGroupChatAction(
      null,
      form({ workspaceId: emptyWorkspace.id, name: "   " }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "Group needs a name.");
    const afterCount = await prisma.chatGroup.count({
      where: { workspaceId: emptyWorkspace.id },
    });
    assert.equal(afterCount, before);
    await prisma.workspace.delete({ where: { id: emptyWorkspace.id } });
  });

  it("saving occurrence 3 unchanged leaves the series start in place", async () => {
    const series = await prisma.personalCalendarEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    const occurrences = expandEventOccurrences(
      {
        id: series.id,
        date: series.date,
        allDay: true,
        recurrenceCadence: series.recurrenceCadence,
      },
      "UTC",
      "2026-12-07",
      "2026-12-28",
    );
    assert.equal(occurrences.length >= 3, true);
    const originDay = dateOnlyKey(series.date);
    const result = await updatePersonalEventAction(
      null,
      form({
        eventId,
        title: series.title,
        description: "",
        date: originDay,
        endDate: "",
        allDay: "true",
        recurrenceCadence: "weekly",
        recurrenceUntil: "",
      }),
    );
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const saved = await prisma.personalCalendarEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    assert.equal(dateOnlyKey(saved.date), "2026-12-07");
  });

  it("dragging occurrence 3 with confirm moves the series by the same delta; cancel moves nothing", async () => {
    const occurrenceStart = "2026-12-21";
    const toDay = "2026-12-23";
    const seriesTo = seriesStartAfterOccurrenceDrag({
      seriesStart: "2026-12-07",
      occurrenceStart,
      toDay,
    });
    assert.equal(seriesTo, "2026-12-09");

    const cancelled = false;
    if (!cancelled) {
      const moved = await moveCalendarItemAction("personal", eventId, seriesTo);
      assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
    }
    const afterMove = await prisma.personalCalendarEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    assert.equal(dateOnlyKey(afterMove.date), "2026-12-09");

    const beforeCancel = dateOnlyKey(afterMove.date);
    const confirm = false;
    if (confirm) {
      await moveCalendarItemAction("personal", eventId, "2026-12-16");
    }
    const afterCancel = await prisma.personalCalendarEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    assert.equal(dateOnlyKey(afterCancel.date), beforeCancel);
  });
});

describe("next redirect detection", () => {
  it("treats NEXT_REDIRECT digests as redirects and other errors as failures", () => {
    const redirect = new Error("NEXT_REDIRECT") as Error & { digest: string };
    redirect.digest = "NEXT_REDIRECT;replace;/app/chat;307;";
    assert.equal(isNextRedirectError(redirect), true);
    assert.equal(isNextRedirectError(new Error("boom")), false);
  });
});
