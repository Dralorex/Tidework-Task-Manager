import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";

let sendShouldFail = false;

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: () => undefined,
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

mock.module("@/lib/mail", {
  namedExports: {
    sendEmail: async () =>
      sendShouldFail
        ? { ok: false as const, error: "forced send failure" }
        : { ok: true as const, mocked: true },
    getAppBaseUrl: () => "http://localhost:3000",
    getEmailFrom: () => "Rowgon <onboarding@resend.dev>",
  },
});

import { prisma } from "./db";

const skipDb = !canSeedTestDatabase();
const stamp = `pw-reset-${Date.now()}`;

describe(
  "password reset send failure",
  { skip: skipDb ? "Needs a local or test-named database." : false },
  () => {
    let emailedUserId = "";
    let usernameOnlyId = "";

    before(async () => {
      const emailed = await prisma.user.create({
        data: {
          username: `${stamp}-emailed`,
          email: `${stamp}@example.test`,
          passwordHash: "test-hash",
        },
      });
      emailedUserId = emailed.id;
      const usernameOnly = await prisma.user.create({
        data: {
          username: `${stamp}-nousermail`,
          passwordHash: "test-hash",
        },
      });
      usernameOnlyId = usernameOnly.id;
    });

    after(async () => {
      await prisma.passwordResetToken.deleteMany({
        where: { userId: { in: [emailedUserId, usernameOnlyId].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: { username: { startsWith: stamp } },
      });
    });

    it("returns the same public result for unknown, username-only, and send failure", async () => {
      const { requestPasswordResetAction } = await import(
        "../app/actions/auth"
      );
      const unknown = await requestPasswordResetAction(
        null,
        (() => {
          const fd = new FormData();
          fd.set("identifier", `${stamp}-missing`);
          return fd;
        })(),
      );
      const usernameOnly = await requestPasswordResetAction(
        null,
        (() => {
          const fd = new FormData();
          fd.set("identifier", `${stamp}-nousermail`);
          return fd;
        })(),
      );
      sendShouldFail = true;
      const failedSend = await requestPasswordResetAction(
        null,
        (() => {
          const fd = new FormData();
          fd.set("identifier", `${stamp}@example.test`);
          return fd;
        })(),
      );
      sendShouldFail = false;
      assert.equal(unknown.ok, true);
      assert.equal(usernameOnly.ok, true);
      assert.equal(failedSend.ok, true);
      if (unknown.ok && usernameOnly.ok && failedSend.ok) {
        assert.equal(unknown.emailed, true);
        assert.equal(usernameOnly.emailed, true);
        assert.equal(failedSend.emailed, true);
        assert.deepEqual(Object.keys(unknown).sort(), Object.keys(failedSend).sort());
        assert.deepEqual(
          Object.keys(usernameOnly).sort(),
          Object.keys(failedSend).sort(),
        );
      }
    });
  },
);
