import { createRequire } from "node:module";
import { mock } from "node:test";
import { randomSessionToken } from "../../../e2e/fixtures/guard";
import { installDom } from "./dom";

/** The request-scoped pieces of Next that actions and pages read. */
export const session = { token: "" };
export const router = {
  refreshes: 0,
  pushes: [] as string[],
  failRefresh: false,
  redirectRefresh: false,
};

export function mockNext() {
  mock.module("server-only", { namedExports: {} });
  mock.module("next/headers", {
    namedExports: {
      cookies: async () => ({
        get: (name: string) =>
          name === "rowgon_session" && session.token ? { value: session.token } : undefined,
        set: () => {},
        delete: () => {},
      }),
      headers: async () => new Headers(),
    },
  });
  mock.module("next/cache", {
    namedExports: { revalidatePath: () => {}, revalidateTag: () => {} },
  });
  // `after` needs a live request; everything else in next/server stays real.
  const nextServer = createRequire(import.meta.url)("next/server");
  mock.module("next/server", {
    namedExports: {
      NextResponse: nextServer.NextResponse,
      NextRequest: nextServer.NextRequest,
      after: () => {},
    },
  });
  const fail = (digest: string) => () => {
    const error = new Error(digest) as Error & { digest: string };
    error.digest = digest;
    throw error;
  };
  mock.module("next/navigation", {
    namedExports: {
      redirect: (url: string) => fail(`NEXT_REDIRECT;replace;${url};307;`)(),
      notFound: fail("NEXT_NOT_FOUND"),
      useRouter: () => ({
        refresh: () => {
          if (router.failRefresh) throw new Error("refresh failed");
          if (router.redirectRefresh) fail("NEXT_REDIRECT;replace;/login;307;")();
          router.refreshes += 1;
        },
        push: (url: string) => void router.pushes.push(url),
        replace: () => {},
      }),
      usePathname: () => "/",
      useSearchParams: () => new URLSearchParams(),
    },
  });
  return installDom();
}

export async function makeUser(username: string) {
  const { prisma } = await import("../db");
  const user = await prisma.user.create({ data: { username, passwordHash: "x" } });
  const token = randomSessionToken();
  await prisma.session.create({
    data: { token, userId: user.id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
  });
  return { id: user.id, username, token };
}

export function form(fields: Record<string, string>) {
  const data = new globalThis.FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

/** Everything a server page hands to its children, as searchable text. */
export function pageText(tree: unknown) {
  const seen = new WeakSet<object>();
  return JSON.stringify(tree, (key, value) => {
    if (key === "_owner" || key === "_store") return undefined;
    if (value && typeof value === "object") {
      if (seen.has(value)) return undefined;
      seen.add(value);
    }
    return typeof value === "bigint" ? String(value) : value;
  });
}

/** Renders a client component and lets a test click through it. */
export async function mount(element: import("react").ReactElement) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  const button = (label: string) => {
    const hit = [...document.body.querySelectorAll("button")].find(
      (node) => node.textContent === label || node.getAttribute("aria-label") === label,
    );
    if (!hit) throw new Error(`No button "${label}" in: ${document.body.textContent}`);
    return hit;
  };
  return {
    host,
    button,
    text: () => document.body.textContent ?? "",
    click: (label: string) => act(async () => button(label).click()),
    /** Clicks any element, for rows and cells that are not buttons. */
    open: (selector: string) =>
      act(async () => document.body.querySelector<HTMLElement>(selector)!.click()),
    type: (selector: string, value: string) =>
      act(async () => {
        const field = document.body.querySelector<HTMLInputElement>(selector)!;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
        setter.call(field, value);
        field.dispatchEvent(new window.Event("input", { bubbles: true }));
      }),
    until: async (done: () => unknown) => {
      for (let i = 0; i < 200; i++) {
        if (await done()) return;
        await act(() => new Promise((resolve) => setTimeout(resolve, 25)));
      }
      throw new Error(`Timed out. Page says: ${document.body.textContent}`);
    },
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
