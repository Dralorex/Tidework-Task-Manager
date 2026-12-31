import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { isValidElement, type ReactNode } from "react";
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
  namedExports: { revalidatePath: () => {}, revalidateTag: () => {} },
});

const dom = installDom();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `push_gate_${Date.now()}`;

type Element = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };

function findByType(node: ReactNode, type: unknown): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByType(child, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as unknown as Element;
  if (element.type === type) return element;
  return findByType(element.props.children, type);
}

describe("push key admin gate", { skip: skipDb }, async () => {
  const { isPlatformAdmin } = await import("./platform-admin");
  const { pushKeyWriteDenied } = await import("./web-push-admin");
  const { prisma } = await import("./db");
  const server = await import("./web-push-server");
  const actions = await import("../app/actions/notifications");
  const { POST } = await import("../app/api/push/vapid-repair/route");

  const users = { admin: { id: "", token: "" }, member: { id: "", token: "" } };

  const config = () => prisma.webPushVapidConfig.findUnique({ where: { id: "default" } });
  const signIn = (who: "admin" | "member" | null) => {
    sessionToken = who ? users[who].token : "";
  };
  const subscribe = () =>
    prisma.webPushSubscription.create({
      data: {
        userId: users.member.id,
        endpoint: `https://push.test/${stamp}/${Math.random()}`,
        p256dh: "p",
        auth: "a",
      },
    });
  const post = (body: unknown) =>
    POST(
      new Request("http://localhost/api/push/vapid-repair", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  const keyForm = (pair: { publicKey: string; privateKey: string }) => {
    const form = new globalThis.FormData();
    form.set("publicKey", pair.publicKey);
    form.set("privateKey", pair.privateKey);
    return form;
  };

  before(async () => {
    for (const who of ["admin", "member"] as const) {
      const user = await prisma.user.create({
        data: { username: `${stamp}_${who}`, passwordHash: "x", platformRole: who },
      });
      users[who] = { id: user.id, token: randomSessionToken() };
      await prisma.session.create({
        data: {
          token: users[who].token,
          userId: user.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
    }
  });

  after(async () => {
    signIn(null);
    await prisma.webPushVapidConfig.deleteMany({ where: { id: "default" } });
    await prisma.user.deleteMany({
      where: { id: { in: [users.admin.id, users.member.id] } },
    });
    await prisma.$disconnect();
  });

  it("treats a normal member as unable to manage push keys", () => {
    assert.equal(isPlatformAdmin({ username: "new_user", platformRole: "member" }), false);
    assert.equal(isPlatformAdmin({ username: "site_admin", platformRole: "admin" }), true);
  });

  it("returns 403 for a signed-in non-admin and 401 when signed out", () => {
    assert.deepEqual(pushKeyWriteDenied({ username: "new_user", platformRole: "member" }), {
      status: 403,
      error: "Only a site admin can change push keys.",
    });
    assert.deepEqual(pushKeyWriteDenied(null), { status: 401, error: "Sign in required." });
    assert.equal(pushKeyWriteDenied({ username: "site_admin", platformRole: "admin" }), null);
  });

  it("rejects non-admin saves on both server actions and leaves the keys alone", async () => {
    signIn("member");
    const before = await config();
    const denied = { ok: false, error: "Only a site admin can change push keys." };
    assert.deepEqual(
      await actions.saveWebPushVapidAction(null, keyForm(webpush.generateVAPIDKeys())),
      denied,
    );
    assert.deepEqual(await actions.rotateWebPushVapidAction(), denied);
    assert.deepEqual(await config(), before);
  });

  it("rejects non-admins on the repair endpoint", async () => {
    signIn(null);
    assert.equal((await post({ rotate: true })).status, 401);
    signIn("member");
    const before = await config();
    assert.equal((await post({ rotate: true })).status, 403);
    assert.equal((await post(webpush.generateVAPIDKeys())).status, 403);
    assert.deepEqual(await config(), before);
  });

  it("rotates for an admin, keeps the subject, drops subscriptions, and never returns the private key", async () => {
    signIn("admin");
    const first = webpush.generateVAPIDKeys();
    assert.equal((await post({ ...first, subject: "mailto:keep@rowgon.test" })).status, 200);
    await subscribe();

    const response = await post({ rotate: true });
    assert.equal(response.status, 200);
    const text = await response.text();
    const stored = await config();
    assert.ok(stored);
    assert.notEqual(stored.publicKey, first.publicKey);
    assert.equal(text.includes(stored.privateKey), false);
    assert.equal(JSON.parse(text).publicKey, stored.publicKey);
    assert.equal(stored.subject, "mailto:keep@rowgon.test");
    assert.equal(await prisma.webPushSubscription.count({ where: { userId: users.member.id } }), 0);

    const rotated = await actions.rotateWebPushVapidAction();
    const next = await config();
    assert.ok(rotated.ok && next);
    assert.equal(JSON.stringify(rotated).includes(next.privateKey), false);
    const pair = webpush.generateVAPIDKeys();
    const saved = await actions.saveWebPushVapidAction(null, keyForm(pair));
    assert.equal(JSON.stringify(saved).includes(pair.privateKey), false);
  });

  it("changes neither keys nor subscriptions when dropping subscriptions fails", async () => {
    signIn("admin");
    await subscribe();
    const before = await config();
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION push_gate_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'blocked'; END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER push_gate_block BEFORE DELETE ON "WebPushSubscription" FOR EACH ROW EXECUTE FUNCTION push_gate_block()`,
    );
    try {
      await assert.rejects(server.saveWebPushVapidConfig(webpush.generateVAPIDKeys()));
      assert.deepEqual(await config(), before);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER push_gate_block ON "WebPushSubscription"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION push_gate_block()`);
      await prisma.webPushSubscription.deleteMany({ where: { userId: users.member.id } });
    }
  });

  it("gives only an admin the public key and repair controls on the settings page", async () => {
    const { default: Page } = await import("../app/app/settings/phone/page");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const stored = await config();
    assert.ok(stored);

    signIn("member");
    const member = findByType(await Page(), WebPushSettings);
    assert.equal(member?.props.canRepairKeys, false);
    assert.equal(member?.props.initialPublicKey, "");

    signIn("admin");
    const admin = findByType(await Page(), WebPushSettings);
    assert.equal(admin?.props.canRepairKeys, true);
    assert.equal(admin?.props.initialPublicKey, stored.publicKey);
  });

  it("renders the repair form for admins only and confirms before rotating", async () => {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("{}", { status: 404 });
    let answer = false;
    const prompts: string[] = [];
    dom.window.confirm = (message?: string) => {
      prompts.push(String(message));
      return answer;
    };

    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(WebPushSettings, { canRepairKeys: false })));
      assert.doesNotMatch(host.textContent ?? "", /Repair push keys|Rotate to a fresh pair/);

      await act(async () => root.render(createElement(WebPushSettings, { canRepairKeys: true })));
      assert.match(host.textContent ?? "", /Repair push keys/);
      const rotate = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Rotate to a fresh pair",
      );
      assert.ok(rotate);

      signIn("admin");
      const before = await config();
      await act(async () => rotate.click());
      assert.equal(prompts.length, 1);
      assert.match(prompts[0]!, /Rotate push keys now/);
      assert.deepEqual(await config(), before);

      answer = true;
      await act(async () => {
        rotate.click();
        for (let i = 0; i < 100 && (await config())?.publicKey === before?.publicKey; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      });
      assert.notEqual((await config())?.publicKey, before?.publicKey);
    } finally {
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
    }
  });

  it("lets only an admin clear a database override, and then uses the Vercel pair", async () => {
    const webpush = (await import("web-push")).default;
    const env = webpush.generateVAPIDKeys();
    const override = webpush.generateVAPIDKeys();
    const saved = {
      publicKey: process.env.WEB_PUSH_VAPID_PUBLIC_KEY,
      privateKey: process.env.WEB_PUSH_VAPID_PRIVATE_KEY,
    };
    try {
      signIn("admin");
      await actions.saveWebPushVapidAction(null, keyForm(override));
      assert.equal((await server.getWebPushVapidStatus()).source, "database");

      // Nothing to fall back to: refused, and the override stays.
      delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
      delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
      assert.equal((await actions.clearWebPushVapidOverrideAction()).ok, false);
      assert.equal((await config())!.publicKey, override.publicKey);

      process.env.WEB_PUSH_VAPID_PUBLIC_KEY = env.publicKey;
      process.env.WEB_PUSH_VAPID_PRIVATE_KEY = env.privateKey;
      signIn("member");
      assert.equal((await actions.clearWebPushVapidOverrideAction()).ok, false);
      assert.equal((await server.getWebPushVapidStatus()).source, "database");

      signIn("admin");
      await subscribe();
      const before = await prisma.webPushSubscription.count({
        where: { userId: users.member.id },
      });
      const cleared = await actions.clearWebPushVapidOverrideAction();
      assert.equal(cleared.ok, true);
      assert.equal(cleared.override?.state, "cleared");
      assert.equal(cleared.override?.changedBy, `${stamp}_admin`);
      const status = await server.getWebPushVapidStatus();
      assert.deepEqual(
        [status.source, status.publicKey, status.pairValid],
        ["env", env.publicKey, true],
      );
      assert.equal(
        await prisma.webPushSubscription.count({ where: { userId: users.member.id } }),
        before,
        "saved devices are kept",
      );
      assert.equal((await actions.clearWebPushVapidOverrideAction()).ok, false);
    } finally {
      for (const [name, value] of [
        ["WEB_PUSH_VAPID_PUBLIC_KEY", saved.publicKey],
        ["WEB_PUSH_VAPID_PRIVATE_KEY", saved.privateKey],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      signIn(null);
    }
  });

  it("shows the admin which keys are in use and clears the override from Settings", async () => {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const webpush = (await import("web-push")).default;
    const env = webpush.generateVAPIDKeys();
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = env.publicKey;
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = env.privateKey;
    signIn("admin");
    await actions.saveWebPushVapidAction(null, keyForm(webpush.generateVAPIDKeys()));

    const realFetch = globalThis.fetch;
    const statusRoute = await import("../app/api/push/status/route");
    globalThis.fetch = (async () => statusRoute.GET()) as typeof fetch;
    dom.window.confirm = () => true;
    const host = document.createElement("div");
    const root = createRoot(host);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
    const until = async (done: () => unknown) => {
      for (let i = 0; i < 200 && !done(); i++) await act(wait);
    };
    try {
      await act(async () =>
        root.render(
          createElement(WebPushSettings, {
            canRepairKeys: true,
            initialSource: "database",
            initialOverride: await server.getWebPushOverrideInfo(),
          }),
        ),
      );
      assert.match(host.textContent!, /Keys in use: database override/);
      assert.match(host.textContent!, new RegExp(`saved by ${stamp}_admin`));
      const clear = [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Clear database override",
      )!;
      await act(async () => clear.click());
      await until(() => host.textContent!.includes("Vercel environment variables"));
      assert.match(host.textContent!, /Keys in use: Vercel environment variables/);
      assert.match(host.textContent!, /Database override cleared by/);
    } finally {
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
      delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
      delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
      signIn(null);
    }
  });

  it("keeps the newer key source when an older status reply arrives late", async () => {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { WebPushSettings } = await import("../app/components/web-push-settings");
    const webpush = (await import("web-push")).default;
    const env = webpush.generateVAPIDKeys();
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = env.publicKey;
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = env.privateKey;
    signIn("admin");
    await actions.saveWebPushVapidAction(null, keyForm(webpush.generateVAPIDKeys()));

    const realFetch = globalThis.fetch;
    const statusRoute = await import("../app/api/push/status/route");
    // Replies asked for on load are read at once but delivered only when released.
    let holding = true;
    let held = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    globalThis.fetch = (async () => {
      const late = holding;
      const response = await statusRoute.GET();
      if (late) {
        held += 1;
        await gate;
      }
      return response;
    }) as typeof fetch;
    dom.window.confirm = () => true;
    const host = document.createElement("div");
    const root = createRoot(host);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
    const until = async (done: () => unknown) => {
      for (let i = 0; i < 200 && !done(); i++) await act(wait);
    };
    try {
      await act(async () =>
        root.render(
          createElement(WebPushSettings, {
            canRepairKeys: true,
            initialSource: "database",
            initialOverride: await server.getWebPushOverrideInfo(),
          }),
        ),
      );
      await until(() => held >= 2);
      assert.ok(held >= 1, "no status reply was held back");
      holding = false;
      const clear = [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Clear database override",
      )!;
      await act(async () => clear.click());
      await until(() => host.textContent!.includes("Keys in use: Vercel environment variables"));
      assert.match(host.textContent!, /Keys in use: Vercel environment variables/);
      // The replies from before the clear arrive now.
      release();
      await act(wait);
      await act(wait);
      assert.match(host.textContent!, /Keys in use: Vercel environment variables/);
    } finally {
      release();
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
      delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
      delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
      signIn(null);
    }
  });

  it("unsubscribes the old browser subscription after the key changes", async () => {
    const { resubscribeIfPushKeyChanged } = await import("./web-push-client");
    const realFetch = globalThis.fetch;
    let dropped = 0;
    const subscription = { unsubscribe: async () => ((dropped += 1), false) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    Object.assign(dom.window, { PushManager: class {}, Notification: { permission: "granted" } });
    Object.assign(globalThis, { Notification: { permission: "granted" } });
    Object.defineProperty(dom.window.navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: async () => registration },
    });
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ configured: true, publicKey: "new-key" }));
    try {
      dom.window.localStorage.setItem("rowgon_web_push_vapid_v1", "old-key");
      const result = await resubscribeIfPushKeyChanged();
      assert.equal(dropped, 1);
      assert.equal(result.ok, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
