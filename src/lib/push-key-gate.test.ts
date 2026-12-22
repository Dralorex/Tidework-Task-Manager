import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isPlatformAdmin } from "./platform-admin";

function read(path: string) {
  return readFileSync(path, "utf8");
}

describe("push key admin gate", () => {
  it("treats a normal member as unable to manage push keys", () => {
    assert.equal(
      isPlatformAdmin({ username: "new_user", platformRole: "member" }),
      false,
    );
    assert.equal(
      isPlatformAdmin({ username: "site_admin", platformRole: "admin" }),
      true,
    );
  });

  it("keeps the repair form and the current public key off the normal settings page", () => {
    const page = read("src/app/app/settings/phone/page.tsx");
    const ui = read("src/app/components/web-push-settings.tsx");
    assert.match(page, /canManageWebPushKeys\(user\)/);
    assert.match(page, /initialPublicKey=\{canRepairKeys \? \(vapid\.publicKey \?\? ""\) : ""\}/);
    assert.match(ui, /canRepairKeys \? \(/);
    assert.match(ui, /Repair push keys/);
  });

  it("rejects a non-admin save on the server action and the repair endpoint", () => {
    const action = read("src/app/actions/notifications.ts");
    const route = read("src/app/api/push/vapid-repair/route.ts");
    assert.match(action, /if \(!canManageWebPushKeys\(user\)\)/);
    assert.match(action, /Only a site admin can change push keys/);
    assert.match(route, /pushKeyWriteDenied/);
    assert.match(route, /body\.rotate === true/);
    assert.match(route, /status: denied\?\.status \?\? 401/);
    const server = read("src/lib/web-push-server.ts");
    assert.match(server, /prisma\.\$transaction/);
    assert.match(server, /subject: current\?\.subject/);
    const client = read("src/lib/web-push-client.ts");
    assert.match(client, /sub\.unsubscribe\(\)/);
    const ui = read("src/app/components/web-push-settings.tsx");
    assert.match(ui, /window\.confirm/);
    assert.doesNotMatch(route, /privateKey: rotated/);
    assert.doesNotMatch(route, /privateKey: generated/);
    assert.doesNotMatch(action, /privateKey: result/);
  });
});
