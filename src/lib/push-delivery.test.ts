import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { runInNewContext } from "node:vm";
import webpush from "web-push";
import { canSeedTestDatabase, randomSessionToken } from "../../e2e/fixtures/guard";
import { installDom } from "./test-support/dom";

const jar = new Map<string, string>();

mock.module("server-only", { namedExports: {} });
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
    }),
    // Server actions see the same browser name the fetches send.
    headers: async () => new Headers({ "user-agent": dom.window.navigator.userAgent }),
  },
});
mock.module("next/cache", {
  namedExports: {
    revalidatePath: () => {},
    revalidateTag: () => {},
    unstable_cache: (run: unknown) => run,
  },
});

const redirects: string[] = [];
mock.module("next/navigation", {
  namedExports: {
    redirect: (to: string) => void redirects.push(to),
    useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
    usePathname: () => "/app",
    useSearchParams: () => new URLSearchParams(),
  },
});

const dom = installDom();
/** Real-looking browser keys: a P-256 point and a 16-byte secret. */
const P256DH = createECDH("prime256v1").generateKeys("base64url");
const AUTH = Buffer.alloc(16, 7).toString("base64url");
const PUSH = "https://fcm.googleapis.com/fcm/send";
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `push_send_${Date.now()}`;

const serverKeys = webpush.generateVAPIDKeys();
process.env.WEB_PUSH_VAPID_PUBLIC_KEY = serverKeys.publicKey;
process.env.WEB_PUSH_VAPID_PRIVATE_KEY = serverKeys.privateKey;
process.env.WEB_PUSH_VAPID_SUBJECT = "Rowgon <alerts@rowgon.test>";

/** The push service: records what it was handed and answers per address. */
const delivered: { endpoint: string; payload: Record<string, string>; bytes: number; options: Record<string, unknown> }[] = [];
const answers = new Map<string, number | "offline">();
mock.method(webpush, "sendNotification", async (
  target: { endpoint: string },
  body: string,
  options: Record<string, unknown>,
) => {
  const answer = answers.get(target.endpoint);
  if (answer === "offline") throw new Error("socket hang up");
  if (answer) {
    throw Object.assign(new Error("Received unexpected response code"), { statusCode: answer });
  }
  delivered.push({
    endpoint: target.endpoint,
    payload: JSON.parse(body),
    bytes: Buffer.byteLength(body),
    options,
  });
  return { statusCode: 201, body: "", headers: {} };
});

const bytesOf = (key: string) => new Uint8Array(Buffer.from(key, "base64url"));

/** A browser's side of push. */
type Phone = {
  subscription: FakeSubscription | null;
  made: number;
  log: string[];
  /** The browser refuses to drop its subscription. */
  stuck: boolean;
};
type FakeSubscription = {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer };
  toJSON: () => unknown;
  unsubscribe: () => Promise<boolean>;
};

const phone: Phone = { subscription: null, made: 0, log: [], stuck: false };

function subscriptionWith(key: Uint8Array): FakeSubscription {
  const endpoint = `${PUSH}/${stamp}/${phone.made++}`;
  const sub: FakeSubscription = {
    endpoint,
    options: { applicationServerKey: key.slice().buffer as ArrayBuffer },
    toJSON: () => ({ endpoint, keys: { p256dh: P256DH, auth: AUTH } }),
    unsubscribe: async () => {
      if (phone.stuck) return false;
      if (phone.subscription === sub) phone.subscription = null;
      return true;
    },
  };
  return sub;
}

const registration = {
  pushManager: {
    getSubscription: async () => phone.subscription,
    subscribe: async (input: { applicationServerKey: Uint8Array }) => {
      phone.log.push("subscribe");
      return (phone.subscription = subscriptionWith(input.applicationServerKey));
    },
  },
};

function setBrowser(input: {
  permission?: "default" | "granted" | "denied";
  answer?: "granted" | "denied";
  push?: boolean;
  userAgent?: string;
}) {
  const permission = input.permission ?? "granted";
  const notification = {
    permission,
    requestPermission: async () => {
      phone.log.push("ask");
      if (notification.permission === "default") {
        notification.permission = input.answer ?? "granted";
      }
      return notification.permission;
    },
  };
  Object.defineProperty(globalThis, "Notification", { configurable: true, value: notification });
  const win = dom.window as unknown as Record<string, unknown>;
  delete win.Notification;
  delete win.PushManager;
  if (input.push !== false) {
    win.Notification = notification;
    win.PushManager = class {};
  }
  Object.defineProperty(dom.window.navigator, "userAgent", {
    configurable: true,
    value: input.userAgent ?? "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Firefox/140.0",
  });
  Object.defineProperty(dom.window.navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: async () => registration,
      getRegistration: async () => registration,
      ready: Promise.resolve(registration),
    },
  });
}

describe("phone push delivery", { skip: skipDb, concurrency: false }, async () => {
  const { prisma } = await import("./db");
  const server = await import("./web-push-server");
  const client = await import("./web-push-client");
  const actions = await import("../app/actions/notifications");
  const social = await import("../app/actions/social");
  const route = await import("../app/api/push/subscribe/route");
  const keyRoute = await import("../app/api/push/vapid-public/route");
  const statusRoute = await import("../app/api/push/status/route");

  const people = { me: { id: "", token: "" }, other: { id: "", token: "" } };
  const realFetch = globalThis.fetch;

  /** The app's own fetch, answered by the real route handlers. */
  const appFetch = async (input: unknown, init?: RequestInit) => {
    const path = String(input);
    phone.log.push(`${init?.method ?? "GET"} ${path}`);
    const headers = new Headers(init?.headers);
    headers.set("user-agent", dom.window.navigator.userAgent);
    const request = new Request(`http://localhost${path}`, { ...init, headers });
    if (path === "/api/push/vapid-public") return keyRoute.GET();
    if (path === "/api/push/status") {
      return init?.method === "POST" ? statusRoute.POST(request) : statusRoute.GET(request);
    }
    if (path === "/api/push/subscribe") {
      return init?.method === "DELETE" ? route.DELETE(request) : route.POST(request);
    }
    return new Response("{}", { status: 404 });
  };

  const signIn = (who: keyof typeof people) => {
    jar.set("rowgon_session", people[who].token);
  };
  const rows = (who: keyof typeof people = "me") =>
    prisma.webPushSubscription.findMany({
      where: { userId: people[who].id },
      orderBy: { createdAt: "asc" },
    });
  const addDevice = (name: string, userAgent: string, who: keyof typeof people = "me") =>
    prisma.webPushSubscription.create({
      data: {
        userId: people[who].id,
        endpoint: `${PUSH}/${stamp}/${name}`,
        p256dh: P256DH,
        auth: AUTH,
        userAgent,
      },
    });
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15";

  before(async () => {
    for (const who of ["me", "other"] as const) {
      const user = await prisma.user.create({
        data: { username: `${stamp}_${who}`, passwordHash: "x" },
      });
      people[who] = { id: user.id, token: randomSessionToken() };
      await prisma.session.create({
        data: {
          token: people[who].token,
          userId: user.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
    }
    globalThis.fetch = appFetch as typeof fetch;
  });

  beforeEach(async () => {
    signIn("me");
    await prisma.webPushSubscription.deleteMany({
      where: { userId: { in: [people.me.id, people.other.id] } },
    });
    delivered.length = 0;
    answers.clear();
    phone.subscription = null;
    phone.log = [];
    phone.stuck = false;
    jar.clear();
    // Sign-ins left by an earlier test would keep unrecorded devices live.
    await prisma.session.deleteMany({
      where: {
        userId: { in: [people.me.id, people.other.id] },
        token: { notIn: [people.me.token, people.other.token] },
      },
    });
    // Signing out deletes the session, so each test gets live ones.
    for (const { id, token } of Object.values(people)) {
      await prisma.session.upsert({
        where: { token },
        create: { token, userId: id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
        update: { expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
      });
    }
    signIn("me");
    redirects.length = 0;
    dom.window.localStorage.clear();
    setBrowser({});
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await prisma.user.deleteMany({ where: { id: { in: [people.me.id, people.other.id] } } });
    await prisma.$disconnect();
  });

  it("asks for permission before any network wait, then stores a row", async () => {
    setBrowser({ permission: "default" });
    assert.deepEqual(await client.subscribeWebPush(), { ok: true, transferred: false });
    assert.equal(phone.log[0], "ask");
    const [row] = await rows();
    assert.equal(row.endpoint, phone.subscription!.endpoint);
    assert.equal(row.p256dh, P256DH);
  });

  it("delivers to every saved device and reports each one", async () => {
    await client.subscribeWebPush();
    await addDevice("iphone", iphone);
    await addDevice("theirs", iphone, "other");

    const result = await actions.sendTestWebPushAction(phone.subscription!.endpoint);
    assert.ok(result.ok);
    assert.deepEqual([result.sent, result.attempted], [2, 2]);
    assert.deepEqual(
      result.devices.map((d) => [d.current, d.outcome]).sort(),
      [[false, "sent"], [true, "sent"]],
    );
    assert.equal(result.devices.find((d) => !d.current)!.label, "iPhone · Home Screen app");
    assert.equal(delivered.length, 2);
    assert.equal(delivered[0].payload.title, "Rowgon test");
    assert.equal(delivered[0].options.urgency, "high");
    assert.equal(delivered[0].options.TTL, 43200);
    assert.ok(delivered[0].options.timeout);
  });

  for (const gone of [404, 410]) {
    it(`removes a device the push service answers ${gone} for, and keeps the rest`, async () => {
      const dead = await addDevice(`dead-${gone}`, iphone);
      const live = await addDevice(`live-${gone}`, iphone);
      answers.set(dead.endpoint, gone);
      const result = await actions.sendTestWebPushAction(dead.endpoint);
      assert.ok(result.ok);
      assert.deepEqual(result.devices.find((d) => d.current), {
        label: "iPhone · Home Screen app",
        current: true,
        outcome: "gone",
        status: gone,
      });
      assert.deepEqual((await rows()).map((r) => r.id), [live.id]);
    });
  }

  it("reports and logs other failures with their status and keeps the device", async () => {
    const refused = await addDevice("refused", iphone);
    const offline = await addDevice("offline", iphone);
    answers.set(refused.endpoint, 403);
    answers.set(offline.endpoint, "offline");
    const logged: unknown[][] = [];
    const log = mock.method(console, "error", (...args: unknown[]) => void logged.push(args));
    try {
      const result = await actions.sendTestWebPushAction(refused.endpoint);
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.devices!.filter((d) => d.outcome === "error").map((d) => d.status ?? 0).sort(),
        [0, 403],
      );
      assert.equal((await rows()).length, 2);
      assert.ok(logged.some((line) => line.includes(403)));
      assert.ok(logged.some((line) => line.includes("socket hang up")));
    } finally {
      log.mock.restore();
    }
  });

  it("says there is no subscription for a device that has none", async () => {
    const none = await actions.sendTestWebPushAction();
    assert.equal(none.ok, false);
    assert.match(none.ok ? "" : none.error, /No push subscription saved/);
    await addDevice("elsewhere", iphone);
    const result = await actions.sendTestWebPushAction(`${PUSH}/unknown`);
    assert.equal(result.devices![0].outcome, "no-subscription");
    assert.equal(result.devices![0].current, true);
  });

  it("never fails the change that raised an alert, and shortens long text", async () => {
    await addDevice("long", iphone);
    await server.sendWebPushToUsers([people.me.id], {
      title: "t".repeat(500),
      body: "😀".repeat(5000),
    });
    assert.ok(delivered[0].bytes < 4000);
    assert.ok(delivered[0].payload.body.endsWith("…"));

    const delegate = prisma.webPushSubscription;
    const findMany = delegate.findMany;
    Object.assign(delegate, {
      findMany: async () => {
        throw new Error("database is away");
      },
    });
    const log = mock.method(console, "error", () => {});
    try {
      const result = await server.sendWebPushToUsers([people.me.id], { title: "a", body: "b" });
      assert.equal(result.sent, 0);
      assert.ok(result.lastError);
      assert.equal(log.mock.callCount(), 1);
    } finally {
      Object.assign(delegate, { findMany });
      log.mock.restore();
    }
  });

  it("gives push services a subject they accept", () => {
    assert.equal(server.vapidSubject("Rowgon <a@b.co>"), "mailto:a@b.co");
    assert.equal(server.vapidSubject("a@b.co"), "mailto:a@b.co");
    assert.equal(server.vapidSubject("mailto:a@b.co"), "mailto:a@b.co");
    assert.equal(server.vapidSubject("https://rowgon.com"), "https://rowgon.com");
    assert.equal(server.vapidSubject("nonsense"), "mailto:noreply@rowgon.com");
  });

  it("pushes a real event to the person it is for", async () => {
    await addDevice("friend", iphone, "other");
    const form = new globalThis.FormData();
    form.set("username", `${stamp}_other`);
    const result = await social.sendFriendRequestAction(null, form);
    assert.equal(result.ok, true);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].payload.title, "Friend request");
  });

  it("replaces a subscription made under an old key and drops its row", async () => {
    const old = webpush.generateVAPIDKeys().publicKey;
    phone.subscription = subscriptionWith(bytesOf(old));
    await addDevice("old", iphone);
    await prisma.webPushSubscription.updateMany({
      where: { userId: people.me.id },
      data: { endpoint: phone.subscription.endpoint },
    });
    const before = phone.subscription.endpoint;

    assert.deepEqual(await client.resubscribeIfPushKeyChanged(), {
      ok: true,
      transferred: false,
    });
    assert.notEqual(phone.subscription!.endpoint, before);
    assert.deepEqual(
      Buffer.from(phone.subscription!.options.applicationServerKey).toString("base64url"),
      serverKeys.publicKey,
    );
    assert.deepEqual((await rows()).map((r) => r.endpoint), [phone.subscription!.endpoint]);
  });

  it("restores a missing row without taking a device from another account", async () => {
    await client.subscribeWebPush();
    const endpoint = phone.subscription!.endpoint;
    await prisma.webPushSubscription.deleteMany({ where: { endpoint } });
    await client.resubscribeIfPushKeyChanged();
    assert.deepEqual((await rows()).map((r) => r.endpoint), [endpoint]);

    signIn("other");
    await client.resubscribeIfPushKeyChanged();
    assert.equal((await rows("other")).length, 0);
    assert.equal((await rows()).length, 1);
  });

  it("subscribes again after expiry, but not after being turned off", async () => {
    await client.subscribeWebPush();
    phone.subscription = null;
    await client.resubscribeIfPushKeyChanged();
    assert.ok(phone.subscription);

    assert.deepEqual(await client.unsubscribeWebPush(), { ok: true });
    await client.resubscribeIfPushKeyChanged();
    assert.equal(phone.subscription, null);
    // The expired address is replaced, then turning off removes the new one.
    assert.equal((await rows()).length, 0);
  });

  /** Both accounts saved on this device, the way signing in leaves them. */
  async function rosterBoth() {
    const { upsertRosterAccount } = await import("./account-roster");
    for (const who of ["other", "me"] as const) {
      await upsertRosterAccount({
        userId: people[who].id,
        username: `${stamp}_${who}`,
        label: who,
        token: people[who].token,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
    }
  }

  /** Renders a component and clicks its buttons as a person would. */
  async function screen(element: unknown) {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
    const until = async (done: () => unknown) => {
      for (let i = 0; i < 200 && !done(); i++) await act(wait);
    };
    await act(async () => root.render(element as never));
    return {
      text: () => host.textContent ?? "",
      until,
      async click(match: (button: HTMLButtonElement) => boolean) {
        const find = () => [...document.querySelectorAll("button")].find(match);
        await until(find);
        await act(async () => find()!.click());
      },
      async close() {
        await act(async () => root.unmount());
        host.remove();
      },
    };
  }

  const nav = (who: keyof typeof people) =>
    (["me", "other"] as const).map((name) => ({
      userId: people[name].id,
      username: name,
      label: name,
      active: name === who,
    }));
  const named = (text: string) => (b: HTMLButtonElement) => b.textContent === text;

  const alertFriend = async (from: keyof typeof people) => {
    const to = from === "me" ? "other" : "me";
    signIn(from);
    const form = new globalThis.FormData();
    form.set("username", `${stamp}_${to}`);
    await prisma.friendship.deleteMany({
      where: { OR: [{ requesterId: people.me.id }, { requesterId: people.other.id }] },
    });
    assert.equal((await social.sendFriendRequestAction(null, form)).ok, true);
  };

  it("sends nothing to this device after signing out", async () => {
    await rosterBoth();
    await client.subscribeWebPush();
    const { createElement } = await import("react");
    const { AppHamburgerMenu } = await import("../app/components/account-nav-controls");
    const view = await screen(
      createElement(AppHamburgerMenu, {
        accounts: nav("me"),
        quickSettings: {} as never,
      }),
    );
    await view.click((b) => b.getAttribute("aria-label") === "Menu");
    await view.click(named("Sign Out"));
    await view.until(() => redirects.length);
    await view.close();

    assert.equal((await rows()).length, 0);
    assert.equal(phone.subscription, null);
    delivered.length = 0;
    await alertFriend("other");
    assert.equal(delivered.length, 0);
    signIn("me");
    await client.resubscribeIfPushKeyChanged();
    assert.equal(phone.subscription, null, "opening again does not turn it back on");
  });

  it("releases the device when that account is removed from it", async () => {
    await rosterBoth();
    await client.subscribeWebPush();
    signIn("other");
    const { createElement } = await import("react");
    const { RemoveDeviceAccountForm } = await import(
      "../app/components/remove-device-account-form"
    );
    const view = await screen(
      createElement(RemoveDeviceAccountForm, { userId: people.me.id }),
    );
    await view.click(named("Remove"));
    await view.until(() => !phone.subscription);
    await view.close();
    assert.equal((await rows()).length, 0);
    assert.equal(phone.subscription, null);
  });

  it("does not let one account release a device for someone not saved on it", async () => {
    await client.subscribeWebPush();
    signIn("other");
    await assert.rejects(
      actions.releasePushForAccountAction(people.me.id, phone.subscription!.endpoint),
    );
    assert.equal((await rows()).length, 1);
  });

  it("says the device belongs to another account, until that account is told to take it", async () => {
    await client.subscribeWebPush();
    const endpoint = phone.subscription!.endpoint;
    signIn("other");

    const refreshed = await client.resubscribeIfPushKeyChanged();
    assert.equal(refreshed.ok, false);
    assert.equal("ownedByOther" in refreshed && refreshed.ownedByOther, true);

    const tested = await actions.sendTestWebPushAction(endpoint);
    assert.equal(tested.ok, false);
    assert.match(tested.ok ? "" : tested.error, /another account/);
    assert.equal(delivered.length, 0);

    const { createElement } = await import("react");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const view = await screen(createElement(WebPushSettings, {}));
    await view.until(() => view.text().includes("another account"));
    assert.match(view.text(), /subscribed to another account/);
    assert.equal((await rows("other")).length, 0);
    await view.click(named("Enable notifications"));
    await view.until(() => view.text().includes("now go to this account"));
    assert.match(view.text(), /The other account no longer gets them here/);
    await view.close();

    assert.equal((await rows()).length, 0);
    assert.equal((await rows("other")).length, 1);
  });

  it("shows a test as not delivered here when only other devices got it", async () => {
    await client.subscribeWebPush();
    await addDevice("their-phone", iphone, "other");
    signIn("other");
    const text = await settings(test);
    assert.match(text, /This device did not get the test/);
    assert.match(text, /This device: not sent\./);
    assert.deepEqual(delivered.map((d) => d.endpoint), [`${PUSH}/${stamp}/their-phone`]);
  });

  it("creates nothing for another account or a signed-out browser after expiry", async () => {
    await client.subscribeWebPush();
    const oldSubscription = phone.subscription!;
    for (const as of ["other", null] as const) {
      if (as) signIn(as);
      else jar.clear();
      phone.subscription = null;
      phone.log = [];
      await worker().fire("pushsubscriptionchange", { oldSubscription });
      await client.resubscribeIfPushKeyChanged();
      assert.equal(phone.subscription, null);
      assert.ok(!phone.log.includes("subscribe"));
    }
    assert.equal((await rows("other")).length, 0);
    assert.equal((await rows()).length, 1);
  });

  it("refuses a background save that would move or invent a subscription", async () => {
    await client.subscribeWebPush();
    const save = async (body: object) => {
      const response = await route.POST(
        new Request("http://localhost/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ keys: { p256dh: P256DH, auth: AUTH }, ...body }),
        }),
      );
      return response.status;
    };
    const mine = phone.subscription!.endpoint;
    signIn("other");
    assert.equal(await save({ endpoint: mine, sync: true, owner: people.other.id }), 409);
    assert.equal(
      await save({
        endpoint: `${PUSH}/${stamp}/next`,
        oldEndpoint: mine,
        sync: true,
        owner: people.other.id,
      }),
      409,
    );
    assert.equal(await save({ endpoint: `${PUSH}/${stamp}/new`, sync: true, owner: people.me.id }), 409);
    assert.equal((await rows("other")).length, 0);
    assert.deepEqual((await rows()).map((r) => r.endpoint), [mine]);
  });

  it("stays off when the browser will not drop its subscription", async () => {
    await client.subscribeWebPush();
    phone.stuck = true;
    const result = await client.unsubscribeWebPush();
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /stays off/);
    assert.equal((await rows()).length, 0);
    await client.resubscribeIfPushKeyChanged();
    assert.equal((await rows()).length, 0);
    assert.equal(await client.devicePushState(), "off");

    phone.stuck = false;
    assert.equal((await client.subscribeWebPush()).ok, true);
    assert.equal((await rows()).length, 1);
  });

  it("removes this device's row when the browser has already lost the subscription", async () => {
    await client.subscribeWebPush();
    phone.subscription = null;
    assert.deepEqual(await client.unsubscribeWebPush(), { ok: true });
    assert.equal((await rows()).length, 0);
  });

  it("refuses addresses and keys that no push service would give", async () => {
    const save = async (endpoint: string, p256dh = P256DH, auth = AUTH) => {
      const response = await route.POST(
        new Request("http://localhost/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
        }),
      );
      return response.status;
    };
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/a",
      "https://10.0.0.5/push",
      "https://127.0.0.1/push",
      "https://[::1]/push",
      "https://169.254.169.254/latest",
      "https://localhost/push",
      "https://fcm.googleapis.com.attacker.example/a",
      "https://attacker.example/a",
      "https://user@fcm.googleapis.com/a",
      "https://fcm.googleapis.com:8443/a",
      "not a url",
    ]) {
      assert.equal(await save(endpoint), 400, endpoint);
    }
    const good = `${PUSH}/${stamp}/keys`;
    for (const [p256dh, auth] of [
      ["p256", AUTH],
      [P256DH.slice(0, -4), AUTH],
      [Buffer.alloc(65, 1).toString("base64url"), AUTH],
      [P256DH, "auth"],
      [P256DH, Buffer.alloc(32).toString("base64url")],
      [`${P256DH.slice(0, -1)}!`, AUTH],
    ]) {
      assert.equal(await save(good, p256dh, auth), 400, `${p256dh} ${auth}`);
    }
    assert.equal((await rows()).length, 0);

    for (const endpoint of [
      `https://fcm.googleapis.com/wp/${stamp}`,
      `https://updates.push.services.mozilla.com/wpush/v2/${stamp}`,
      `https://web.push.apple.com/${stamp}`,
      `https://wns2-par02p.notify.windows.com/w/?token=${stamp}`,
    ]) {
      assert.equal(await save(endpoint), 200, endpoint);
    }
  });

  it("caps devices per account, but still lets a saved one refresh", async () => {
    for (let i = 0; i < 19; i++) await addDevice(`cap${i}`, iphone);
    assert.equal((await client.subscribeWebPush()).ok, true);
    const held = phone.subscription;
    const again = await client.subscribeWebPush();
    assert.equal(again.ok, true, "an existing device is not a new one");

    phone.subscription = null;
    const over = await client.subscribeWebPush();
    assert.equal(over.ok, false);
    assert.match(over.ok ? "" : over.error, /already has 20 devices/);
    assert.equal((await rows()).length, 20);
    // Replacing one of the twenty is still allowed.
    dom.window.localStorage.clear();
    phone.subscription = held;
    assert.equal((await client.subscribeWebPush({ fresh: true })).ok, true);
    assert.equal((await rows()).length, 20);
  });

  it("does not send to an unsupported address saved earlier", async () => {
    await prisma.webPushSubscription.create({
      data: { userId: people.me.id, endpoint: `https://10.0.0.5/${stamp}`, p256dh: P256DH, auth: AUTH },
    });
    const log = mock.method(console, "error", () => {});
    try {
      await actions.sendTestWebPushAction();
    } finally {
      log.mock.restore();
    }
    assert.equal(delivered.length, 0);
  });

  const sessionOf = (who: keyof typeof people) =>
    prisma.session.findUniqueOrThrow({ where: { token: people[who].token } });

  const expire = (who: keyof typeof people) =>
    prisma.session.update({
      where: { token: people[who].token },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

  it("drops every session and device when the password is reset", async () => {
    await client.subscribeWebPush();
    await addDevice("their-old-phone", iphone);
    await prisma.user.update({
      where: { id: people.me.id },
      data: { email: `${stamp}@example.test` },
    });
    await prisma.passwordResetToken.create({
      data: { userId: people.me.id, token: "482173", expiresAt: new Date(Date.now() + 600_000) },
    });
    jar.clear();
    const form = new globalThis.FormData();
    form.set("identifier", `${stamp}_me`);
    form.set("code", "482173");
    form.set("password", "a-new-Password-123");
    form.set("passwordConfirm", "a-new-Password-123");
    const { resetPasswordAction } = await import("../app/actions/auth");
    const reset = await resetPasswordAction(null, form);
    assert.equal(reset, undefined, JSON.stringify(reset));

    assert.equal(
      await prisma.session.findUnique({ where: { token: people.me.token } }),
      null,
    );
    assert.equal((await rows()).length, 0);
    signIn("other");
    delivered.length = 0;
    await alertFriend("other");
    assert.equal(delivered.length, 0);
  });

  it("stops sending when the sign-in that enabled it expires, until opened again", async () => {
    await client.subscribeWebPush();
    assert.equal((await rows())[0]!.sessionId, (await sessionOf("me")).id);
    await expire("me");
    delivered.length = 0;
    await alertFriend("other");
    assert.equal(delivered.length, 0, "the enabling sign-in has ended");

    // Signing in again and opening the app renews it.
    const token = `${people.me.token}-again`;
    const fresh = await prisma.session.create({
      data: { token, userId: people.me.id, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    jar.set("rowgon_session", token);
    delivered.length = 0;
    const { sendWebPushToUsers } = await import("./web-push-server");
    await sendWebPushToUsers([people.me.id], { title: "t", body: "b" });
    assert.equal(delivered.length, 0, "another running sign-in does not revive it");
    await client.resubscribeIfPushKeyChanged();
    assert.equal((await rows())[0]!.sessionId, fresh.id);
    await sendWebPushToUsers([people.me.id], { title: "t", body: "b" });
    assert.equal(delivered.length, 1);
    await prisma.session.delete({ where: { id: fresh.id } });
    assert.equal((await rows()).length, 0, "ending the sign-in removes its device");
  });

  it("holds an unrecorded device only while its account is signed in somewhere", async () => {
    await addDevice("before-sessions", iphone);
    const { sendWebPushToUsers } = await import("./web-push-server");
    delivered.length = 0;
    await sendWebPushToUsers([people.me.id], { title: "t", body: "b" });
    assert.equal(delivered.length, 1);
    await expire("me");
    delivered.length = 0;
    await sendWebPushToUsers([people.me.id], { title: "t", body: "b" });
    assert.equal(delivered.length, 0);
  });

  /** A row saved before sign-ins were recorded, by a browser with this name. */
  const legacyRow = (name: string, userAgent: string) =>
    prisma.webPushSubscription.create({
      data: {
        userId: people.me.id,
        endpoint: `${PUSH}/${stamp}/${name}`,
        p256dh: P256DH,
        auth: AUTH,
        userAgent,
      },
    });

  /** The fake browser's own name, as the server sees it. */
  const thisBrowser = "ThisPhone/1.0";

  it("turns off a lost legacy subscription, and says so only when it can tell", async () => {
    setBrowser({ userAgent: thisBrowser });
    await legacyRow("lost-here", thisBrowser);
    assert.deepEqual(await client.unsubscribeWebPush(), { ok: true });
    assert.equal((await rows()).length, 0);

    await legacyRow("lost-here", thisBrowser);
    await legacyRow("somewhere-else", "OtherPhone/2.0");
    const result = await client.unsubscribeWebPush();
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /1 saved device\(s\).*left in place/);
    assert.deepEqual(
      (await rows()).map((r) => r.endpoint),
      [`${PUSH}/${stamp}/somewhere-else`],
    );
  });

  it("removes a lost legacy subscription when signing out", async () => {
    setBrowser({ userAgent: thisBrowser });
    await rosterBoth();
    await legacyRow("lost-here", thisBrowser);
    await legacyRow("somewhere-else", "OtherPhone/2.0");
    const { releaseDevicePush } = await import("./release-device-push");
    await releaseDevicePush(people.me.id);
    assert.deepEqual(
      (await rows()).map((r) => r.endpoint),
      [`${PUSH}/${stamp}/somewhere-else`],
    );
  });

  it("offers Turn off, not On, for a row this browser can no longer back", async () => {
    setBrowser({ userAgent: thisBrowser });
    await legacyRow("lost-here", thisBrowser);
    const { createElement } = await import("react");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const view = await screen(createElement(WebPushSettings, {}));
    await view.until(() => view.text().includes("Turn off on this device"));
    assert.doesNotMatch(view.text(), /Turn off notifications/);
    await view.click(named("Turn off on this device"));
    await view.until(() => view.text().includes("turned off"));
    await view.close();
    assert.equal((await rows()).length, 0);
  });

  it("is not On when the browser has a subscription the server does not hold", async () => {
    await client.subscribeWebPush();
    await prisma.webPushSubscription.deleteMany({ where: { userId: people.me.id } });
    assert.equal(await client.devicePushState(), "off");
  });

  it("removes unsupported old addresses, which never count toward the cap", async () => {
    const stale = async (name: string) =>
      prisma.webPushSubscription.create({
        data: {
          userId: people.me.id,
          endpoint: `https://10.0.0.5/${stamp}/${name}`,
          p256dh: P256DH,
          auth: AUTH,
        },
      });
    for (let i = 0; i < 20; i++) await stale(`cap${i}`);
    assert.equal((await client.subscribeWebPush()).ok, true);
    assert.equal((await rows()).length, 1);

    await stale("on-send");
    const log = mock.method(console, "error", () => {});
    try {
      const tested = await actions.sendTestWebPushAction(phone.subscription!.endpoint);
      assert.equal(tested.ok, true);
    } finally {
      log.mock.restore();
    }
    assert.equal((await rows()).length, 1);
  });

  it("refuses to remove every device at once", async () => {
    await addDevice("keep", iphone);
    const response = await route.DELETE(
      new Request("http://localhost/api/push/subscribe", { method: "DELETE" }),
    );
    assert.equal(response.status, 400);
    assert.equal((await rows()).length, 1);
  });

  async function settings(press: string) {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const host = document.createElement("div");
    const root = createRoot(host);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
    const button = () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === press);
    /** Lets React flush between checks, up to a few seconds. */
    const until = async (done: () => unknown) => {
      for (let i = 0; i < 200 && !done(); i++) await act(wait);
    };
    await act(async () => root.render(createElement(WebPushSettings, {})));
    await until(button);
    await act(async () => button()!.click());
    await until(() => host.querySelector("ul") && !host.textContent!.includes("Working…"));
    const text = host.textContent ?? "";
    await act(async () => root.unmount());
    return text;
  }

  const test = "Send test notification";

  it("shows the sent result on the settings page", async () => {
    await client.subscribeWebPush();
    const text = await settings(test);
    assert.match(text, /This device \(Android · Firefox\): sent/);
  });

  it("shows permission denied with what to do, and still tests other devices", async () => {
    await addDevice("other-phone", iphone);
    setBrowser({ permission: "denied" });
    const text = await settings(test);
    assert.match(text, /This device: permission denied\. .*Android Settings/);
    assert.match(text, /iPhone · Home Screen app: sent/);
  });

  it("shows the Home Screen steps in an iPhone tab, which has no push at all", async () => {
    setBrowser({ push: false, userAgent: iphone });
    const text = await settings(test);
    assert.match(text, /This device: not installed\. .*Add to Home Screen/);
  });

  it("shows an unsupported browser", async () => {
    setBrowser({ push: false });
    const text = await settings(test);
    assert.match(text, /This device: not supported\./);
  });

  it("shows no subscription on a device that never turned it on", async () => {
    setBrowser({ permission: "default" });
    await addDevice("another", iphone);
    const text = await settings(test);
    assert.match(text, /This device: no subscription/);
  });

  it("shows a dead address and stops saving it", async () => {
    await client.subscribeWebPush();
    answers.set(phone.subscription!.endpoint, 410);
    const text = await settings(test);
    assert.match(text, /endpoint gone \(410\)/);
    assert.equal(phone.subscription, null);
    assert.equal((await rows()).length, 0);
  });

  it("shows the error status for a refused send", async () => {
    await client.subscribeWebPush();
    answers.set(phone.subscription!.endpoint, 500);
    const log = mock.method(console, "error", () => {});
    try {
      assert.match(await settings(test), /: error 500/);
    } finally {
      log.mock.restore();
    }
  });

  /** Runs public/sw.js the way a browser would and fires its events. */
  function worker() {
    const handlers: Record<string, (event: unknown) => void> = {};
    const shown: { title: string; options: Record<string, unknown> }[] = [];
    const opened: string[] = [];
    const self = {
      location: { origin: "http://localhost" },
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        handlers[name] = handler;
      },
      skipWaiting: async () => {},
      clients: {
        claim: async () => {},
        matchAll: async () => [],
        openWindow: async (url: string) => void opened.push(url),
      },
      registration: {
        pushManager: registration.pushManager,
        showNotification: async (title: string, options: Record<string, unknown>) =>
          void shown.push({ title, options }),
      },
    };
    runInNewContext(readFileSync("public/sw.js", "utf8"), {
      self,
      fetch: appFetch,
      URL,
      atob,
      Uint8Array,
    });
    const fire = async (name: string, event: Record<string, unknown>) => {
      const waits: Promise<unknown>[] = [];
      handlers[name]({ ...event, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
      await Promise.all(waits);
    };
    return { fire, shown, opened };
  }

  it("shows each push, and only tagged ones replace each other", async () => {
    const sw = worker();
    await sw.fire("push", { data: { json: () => ({ title: "A", body: "1" }) } });
    await sw.fire("push", { data: { json: () => ({ title: "B", body: "2", tag: "chat-1" }) } });
    assert.equal("tag" in sw.shown[0].options, false);
    assert.equal(sw.shown[1].options.tag, "chat-1");
    assert.equal(sw.shown[1].options.renotify, true);

    await sw.fire("notificationclick", {
      notification: { close: () => {}, data: { url: "/app/chat" } },
    });
    assert.deepEqual(sw.opened, ["http://localhost/app/chat"]);
  });

  it("saves the replacement when the browser changes the subscription", async () => {
    await client.subscribeWebPush();
    const oldSubscription = phone.subscription!;
    phone.subscription = null;
    await worker().fire("pushsubscriptionchange", { oldSubscription });
    assert.deepEqual((await rows()).map((r) => r.endpoint), [phone.subscription!.endpoint]);
    assert.notEqual(phone.subscription!.endpoint, oldSubscription.endpoint);
  });
});
