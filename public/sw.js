/* Rowgon Web Push service worker — kept vanilla JS for broad browser support. */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

/**
 * Chrome Android treats a site as installable only if a controlling SW has a
 * fetch handler. Pass-through — no offline cache yet; needed for Install /
 * Add to Home Screen (and for Web Push scope).
 */
self.addEventListener("fetch", (event) => {
  event.respondWith(fetch(event.request));
});

self.addEventListener("push", (event) => {
  let data = {
    title: "Rowgon",
    body: "You have a new update.",
    url: "/app/notifications",
    tag: undefined,
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    try {
      const text = event.data?.text();
      if (text) data.body = text;
    } catch {
      /* ignore */
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title || "Rowgon", {
      body: data.body || "",
      icon: "/brand/rowgon-512.png",
      badge: "/brand/favicon-32.png",
      // A shared fallback tag would let each alert silently replace the last.
      ...(data.tag ? { tag: data.tag, renotify: true } : {}),
      data: { url: data.url || "/app/notifications" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "/app/notifications";
  const url = new URL(target, self.location.origin).href;
  const pathWithQuery = `${new URL(url).pathname}${new URL(url).search}${new URL(url).hash}`;

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      // Prefer an already-open Rowgon window (app open) and deep-link into the thread.
      for (const client of all) {
        if (!client.url.startsWith(self.location.origin)) continue;
        if (!("focus" in client)) continue;
        await client.focus();
        try {
          if ("navigate" in client) {
            await client.navigate(url);
            return;
          }
        } catch {
          /* fall through to postMessage */
        }
        try {
          client.postMessage({ type: "rowgon-navigate", url: pathWithQuery });
          return;
        } catch {
          /* try next client */
        }
      }

      // App closed / no window — open the deep link fresh.
      if (self.clients.openWindow) {
        await self.clients.openWindow(url);
      }
    })(),
  );
});

function keyBytes(base64) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** The browser replaced or expired the subscription: save a new one. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      // Replace it only for the account that owns the old one. Signed out, or
      // signed in as someone else, nothing is created: opening the app as the
      // owner restores it.
      const oldEndpoint = event.oldSubscription?.endpoint;
      if (!oldEndpoint) return;
      const check = await fetch("/api/push/status", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: oldEndpoint }),
      });
      if (!check.ok || (await check.json()).state !== "mine") return;
      const res = await fetch("/api/push/vapid-public", { credentials: "same-origin" });
      const { publicKey } = await res.json();
      if (!publicKey) throw new Error("Push is not set up on the server.");
      const subscription =
        event.newSubscription ||
        (await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }));
      const saved = await fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...subscription.toJSON(),
          sync: true,
          oldEndpoint,
        }),
      });
      // Reopening the app retries through the normal refresh.
      if (!saved.ok) throw new Error(`Saving the new subscription failed (${saved.status}).`);
    })(),
  );
});
