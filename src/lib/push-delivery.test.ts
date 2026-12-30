import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { runInNewContext } from "node:vm";
import webpush from "web-push";
import { canSeedTestDatabase, randomSessionToken } from "../../e2e/fixtures/guard";
import { installDom } from "./test-support/dom";

let sessionToken = "";

mock.module("server-only", { namedExports: {} });
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (name: string) =>
        name === "rowgon_session" && sessionToken ? { value: sessionToken } : undefined,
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
    unstable_cache: (run: unknown) => run,
  },
});

const dom = installDom();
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
};
type FakeSubscription = {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer };
  toJSON: () => unknown;
  unsubscribe: () => Promise<boolean>;
};

const phone: Phone = { subscription: null, made: 0, log: [] };

function subscriptionWith(key: Uint8Array): FakeSubscription {
  const endpoint = `https://push.test/${stamp}/${phone.made++}`;
  const sub: FakeSubscription = {
    endpoint,
    options: { applicationServerKey: key.slice().buffer as ArrayBuffer },
    toJSON: () => ({ endpoint, keys: { p256dh: "p256", auth: "auth" } }),
    unsubscribe: async () => {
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
    if (path === "/api/push/status") return statusRoute.GET();
    if (path === "/api/push/subscribe") {
      return init?.method === "DELETE" ? route.DELETE(request) : route.POST(request);
    }
    return new Response("{}", { status: 404 });
  };

  const signIn = (who: keyof typeof people) => {
    sessionToken = people[who].token;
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
        endpoint: `https://push.test/${stamp}/${name}`,
        p256dh: "p256",
        auth: "auth",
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
    assert.deepEqual(await client.subscribeWebPush(), { ok: true });
    assert.equal(phone.log[0], "ask");
    const [row] = await rows();
    assert.equal(row.endpoint, phone.subscription!.endpoint);
    assert.equal(row.p256dh, "p256");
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
    const result = await actions.sendTestWebPushAction("https://push.test/unknown");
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

    assert.deepEqual(await client.resubscribeIfPushKeyChanged(), { ok: true });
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
    // The row from before the expiry stays until the service answers 410.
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
