"use client";

import type { WebPushOverrideInfo } from "@/lib/web-push-server";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  clearWebPushVapidOverrideAction,
  rotateWebPushVapidAction,
  saveWebPushVapidAction,
  sendTestWebPushAction,
} from "@/app/actions/notifications";
import {
  currentPushEndpoint,
  devicePushState,
  OTHER_ACCOUNT_HELP,
  pushSupport,
  savedPushEndpoint,
  resubscribeIfPushKeyChanged,
  subscribeWebPush,
  unsubscribeWebPush,
  writePushPromptPref,
} from "@/lib/web-push-client";
import type { TestWebPushDevice } from "@/app/actions/notifications";

type Status =
  | "loading"
  | "unsupported"
  | "not-installed"
  | "off"
  | "on"
  | "other"
  | "denied";

function deviceLine(device: TestWebPushDevice, help: string) {
  const name = device.current ? `This device (${device.label})` : device.label;
  const text = {
    sent: "sent — accepted by the push service",
    "no-subscription": `no subscription. ${help || "Tap Enable notifications here."}`,
    "other-account": `not sent. ${OTHER_ACCOUNT_HELP}`,
    unsupported: "removed. Its saved address isn’t from a supported push service.",
    gone: `endpoint gone (${device.status}) and removed. Turn notifications on again on that device.`,
    error: `error ${device.status ?? "(no answer from the push service)"}`,
  }[device.outcome];
  return `${device.current && device.label === "This device" ? "This device" : name}: ${text}`;
}

type ServerPushStatus = {
  configured: boolean;
  pairValid: boolean;
  source: "database" | "env" | "none";
  publicKeyPrefix: string | null;
  subscriptionCount: number;
  /** Saved rows that look like this device's. */
  onThisDevice?: number;
};

const justSaved: WebPushOverrideInfo = {
  state: "active",
  changedAt: null,
  changedBy: "you",
  envUsable: true,
};

function sourceLine(source: "database" | "env" | "none") {
  if (source === "database") return "database override";
  return source === "env" ? "Vercel environment variables" : "none";
}

function overrideLine(info: WebPushOverrideInfo) {
  if (info.state === "none") return "No database override has been saved.";
  const who = `${info.changedBy ?? "an account that no longer exists"}${
    info.changedAt ? ` on ${info.changedAt.slice(0, 10)}` : " just now"
  }`;
  if (info.state === "cleared") return `Database override cleared by ${who}.`;
  const saved = `Database override saved by ${who}.`;
  if (info.state === "ignored") return `${saved} Its keys don’t match, so it is ignored.`;
  return info.envUsable
    ? saved
    : `${saved} It can’t be cleared: Vercel has no matching pair to fall back to.`;
}

export function WebPushSettings({
  initialServerSubscriptionCount = 0,
  initialPairValid = true,
  initialConfigured = true,
  initialPublicKey = "",
  initialSource = "env" as const,
  initialOverride = null,
  canRepairKeys = false,
}: {
  initialServerSubscriptionCount?: number;
  initialPairValid?: boolean;
  initialConfigured?: boolean;
  initialPublicKey?: string;
  initialSource?: "database" | "env" | "none";
  canRepairKeys?: boolean;
  initialOverride?: WebPushOverrideInfo | null;
}) {
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState("");
  const [report, setReport] = useState<string[]>([]);
  const [server, setServer] = useState<ServerPushStatus>({
    configured: initialConfigured,
    pairValid: initialPairValid,
    source: initialSource,
    publicKeyPrefix: initialPublicKey.slice(0, 12) || null,
    subscriptionCount: initialServerSubscriptionCount,
  });
  const [publicKey, setPublicKey] = useState(initialPublicKey);
  const [override, setOverride] = useState(initialOverride);
  const [privateKey, setPrivateKey] = useState("");
  const [pending, startTransition] = useTransition();

  const latestStatusRequest = useRef(0);

  async function refreshServerStatus() {
    const request = ++latestStatusRequest.current;
    try {
      const res = await fetch("/api/push/status", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        configured?: boolean;
        pairValid?: boolean;
        source?: "database" | "env" | "none";
        publicKeyPrefix?: string | null;
        subscriptionCount?: number;
        onThisDevice?: number;
      };
      // An older reply that arrives late must not undo a newer one.
      if (request !== latestStatusRequest.current) return;
      setServer({
        configured: Boolean(data.configured),
        pairValid: data.pairValid !== false,
        source: data.source ?? "none",
        publicKeyPrefix: data.publicKeyPrefix ?? null,
        subscriptionCount: Number(data.subscriptionCount ?? 0),
        onThisDevice: Number(data.onThisDevice ?? 0),
      });
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void (async () => {
      void refreshServerStatus();
      // Repair first, so the state shown below is the state after it.
      const repaired = resubscribeIfPushKeyChanged().then(async (result) => {
        // Another account's device has its own panel below.
        if (!result.ok && !result.ownedByOther) setError(result.error);
        await refreshServerStatus();
      });
      const support = pushSupport();
      if (support.state !== "ready") {
        setHelp(support.help);
        setStatus(support.state);
        return;
      }
      await repaired;
      setStatus(await devicePushState());
    })();
  }, []);

  async function enable(fresh = false) {
    setBusy(true);
    setMessage(null);
    setError(null);
    setReport([]);
    const result = await subscribeWebPush({ fresh });
    await refreshServerStatus();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      const support = pushSupport();
      if (support.state !== "ready") {
        setHelp(support.help);
        setStatus(support.state);
      }
      return;
    }
    setStatus("on");
    setMessage(
      result.transferred
        ? "Alerts on this device now go to this account. The other account no longer gets them here."
        : "Phone notifications are on for this device. Use “Send test” to confirm.",
    );
  }

  async function disable() {
    setBusy(true);
    setMessage(null);
    setError(null);
    setReport([]);
    const result = await unsubscribeWebPush();
    await refreshServerStatus();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setStatus(await devicePushState());
      return;
    }
    setStatus("off");
    setMessage("Phone notifications turned off on this device.");
  }

  /** Repairs this device the same way opening the app does, then reports. */
  async function sendTest() {
    setBusy(true);
    setMessage(null);
    setError(null);
    setReport([]);
    const support = pushSupport();
    const synced = await resubscribeIfPushKeyChanged();
    const local =
      support.state === "denied"
        ? `This device: permission denied. ${support.help}`
        : support.state !== "ready"
          ? `This device: ${support.state === "not-installed" ? "not installed" : "not supported"}. ${support.help}`
          : null;
    try {
      const endpoint = local ? undefined : await currentPushEndpoint();
      if (!local) setStatus(await devicePushState());
      const result = await sendTestWebPushAction(endpoint);
      const devices = result.devices ?? [];
      const thisDeviceHelp = synced.ok ? "" : synced.error;
      setReport([
        ...(local ? [local] : []),
        ...devices
          .filter((device) => !(local && device.outcome === "no-subscription" && device.current))
          .map((device) => deviceLine(device, device.current ? thisDeviceHelp : "")),
      ]);
      // A dead address must not be saved again on the next visit.
      if (devices.some((device) => device.current && device.outcome === "gone")) {
        await unsubscribeWebPush();
        setStatus("off");
      }
      const elsewhere = devices.some(
        (device) => device.current && device.outcome === "other-account",
      );
      if (!result.ok) setError(result.error);
      else if (elsewhere) {
        setError(
          `This device did not get the test: it is subscribed to another account. Sent to ${result.sent} of ${result.attempted} of your other device(s).`,
        );
      } else {
        setMessage(
          `Test sent to ${result.sent} of ${result.attempted} device(s). If one shows nothing within a minute, check that phone’s own notification and focus settings.`,
        );
      }
    } catch {
      if (local) setReport([local]);
      setError("Couldn’t reach the server to send the test. Check your connection.");
    }
    await refreshServerStatus();
    setBusy(false);
  }

  function resetPrompt() {
    writePushPromptPref(null);
    setMessage("We’ll ask again next time you’re eligible.");
    setError(null);
  }

  function onSaveVapid(formData: FormData) {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await saveWebPushVapidAction(null, formData);
      await refreshServerStatus();
      if (!result?.ok) {
        setError(result?.error ?? "Couldn’t save VAPID keys.");
        return;
      }
      setPrivateKey("");
      setOverride(justSaved);
      setMessage(
        "Matching VAPID keys saved. Tap Re-save on each device, then Send test.",
      );
    });
  }

  function onClearOverride() {
    setMessage(null);
    setError(null);
    if (
      !window.confirm(
        "Stop using the database keys? Devices subscribed with them re-subscribe the next time Rowgon is opened on them.",
      )
    ) {
      return;
    }
    startTransition(async () => {
      const result = await clearWebPushVapidOverrideAction();
      await refreshServerStatus();
      if (!result?.ok) {
        setError(result?.error ?? "Couldn’t clear the database keys.");
        return;
      }
      if (result.override) setOverride(result.override);
      setPublicKey("");
      setMessage("Database keys cleared. Push now uses the Vercel environment keys.");
    });
  }

  const browserOnServerOff =
    status === "on" &&
    server.configured &&
    server.pairValid &&
    server.subscriptionCount === 0;
  const pairBroken = server.configured && !server.pairValid;
  const needsRepair = canRepairKeys && (!server.configured || pairBroken);

  function onRotateKeys() {
    setMessage(null);
    setError(null);
    if (
      !window.confirm(
        "Rotate push keys now? Every device will need to turn notifications on again.",
      )
    ) {
      return;
    }
    startTransition(async () => {
      const result = await rotateWebPushVapidAction();
      await refreshServerStatus();
      if (!result?.ok) {
        setError(result?.error ?? "Couldn’t rotate push keys.");
        return;
      }
      setOverride(justSaved);
      if (result.publicKey) setPublicKey(result.publicKey);
      setPrivateKey("");
      setMessage(
        "Fresh push keys saved. Each device needs to turn notifications on again.",
      );
    });
  }

  return (
    <div className="space-y-3 text-sm text-[color:var(--tide-deep)]/75">
        {status === "loading" ? <p>Checking this device…</p> : null}

        {status === "unsupported" ? (
          <p>This browser doesn’t support web push notifications. {help}</p>
        ) : null}

        {status === "not-installed" ? (
          <p>
            Add Rowgon to your <strong>Home Screen</strong> first. {help}
          </p>
        ) : null}

        {status === "other" ? (
          <div className="space-y-2">
            <p>{OTHER_ACCOUNT_HELP}</p>
            <button
              type="button"
              disabled={busy || pairBroken}
              onClick={() => void enable()}
              className="tide-btn-primary disabled:opacity-60"
            >
              {busy ? "Enabling…" : "Enable notifications"}
            </button>
          </div>
        ) : null}

        {status === "denied" ? (
          <p>Notifications are blocked. {help}</p>
        ) : null}

        {pairBroken ? (
          <p className="rounded-lg bg-[#E85D4C]/12 px-3 py-2 text-[#9b2f22]">
            {canRepairKeys
              ? "Server VAPID keys don’t match — push providers reject every send (phone and computer). Repair or rotate the keys, then Re-save this device and Send test."
              : "Phone notifications are temporarily unavailable. Try again later."}
          </p>
        ) : null}

        {status === "off" || status === "on" ? (
          <>
            <p>
              {status === "on"
                ? "This device will get lock-screen alerts for chats, tasks, and invites."
                : "Enable to get lock-screen alerts even when Rowgon is closed."}
            </p>
            <p className="text-[color:var(--tide-deep)]/55">
              Server:{" "}
              {!server.configured
                ? "push not configured (missing VAPID keys)."
                : !server.pairValid
                  ? "keys present but public/private don’t match — sends will fail."
                  : server.subscriptionCount === 0
                    ? `keys OK (${server.source}); no devices saved for your account yet.`
                    : `keys OK (${server.source}); ${server.subscriptionCount} device${server.subscriptionCount === 1 ? "" : "s"} saved.`}
            </p>
            {browserOnServerOff ? (
              <p className="rounded-lg bg-[#E85D4C]/12 px-3 py-2 text-[#9b2f22]">
                This browser looks “on”, but the server has no subscription saved —
                chat pushes can’t reach you. Tap <strong>Re-save this device</strong>{" "}
                or <strong>Send test</strong>.
              </p>
            ) : null}
            <p className="text-[color:var(--tide-deep)]/55">
              Tip: on iPhone use the Home Screen app (not Safari/Chrome tabs). Use
              “Send test” first — if that fails, chat pushes won’t work either.
            </p>
            <div className="flex flex-wrap gap-2">
              {status === "off" ? (
                <button
                  type="button"
                  disabled={busy || pairBroken}
                  onClick={() => void enable()}
                  className="tide-btn-primary disabled:opacity-60"
                >
                  {busy ? "Enabling…" : "Enable notifications"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy || pairBroken}
                    onClick={() => void enable(true)}
                    className="tide-btn-secondary disabled:opacity-60"
                  >
                    Re-save this device
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void disable()}
                    className="tide-btn-secondary disabled:opacity-60"
                  >
                    Turn off on this device
                  </button>
                </>
              )}
              {status === "off" && (savedPushEndpoint() || server.onThisDevice) ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void disable()}
                  className="tide-btn-secondary disabled:opacity-60"
                >
                  Turn off on this device
                </button>
              ) : null}
              <button
                type="button"
                onClick={resetPrompt}
                className="text-sm text-[color:var(--tide-deep)]/55 underline-offset-2 hover:underline"
              >
                Reset “don’t ask” / snooze
              </button>
            </div>
          </>
        ) : null}

        {status !== "loading" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void sendTest()}
            className="tide-btn-primary disabled:opacity-60"
          >
            {busy ? "Working…" : "Send test notification"}
          </button>
        ) : null}

        {report.length > 0 ? (
          <ul aria-label="Test result per device" className="space-y-1">
            {report.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        ) : null}

        {canRepairKeys ? (
        <details className="rounded-lg border border-[#0A3D45]/12 p-3" open={needsRepair}>
          <summary className="cursor-pointer font-medium text-[color:var(--tide-deep)]">
            Repair push keys
          </summary>
          <div className="mt-3 space-y-2">
            <p>
              <strong>Keys in use:</strong> {sourceLine(server.source)}
              {server.publicKeyPrefix ? ` (public key starts ${server.publicKeyPrefix})` : ""}
            </p>
            {override ? <p>{overrideLine(override)}</p> : null}
            {override && (override.state === "active" || override.state === "ignored") ? (
              <button
                type="button"
                disabled={pending || !override.envUsable}
                onClick={onClearOverride}
                className="tide-btn-secondary disabled:opacity-60"
              >
                Clear database override
              </button>
            ) : null}
          </div>
          <form action={onSaveVapid} className="mt-3 space-y-3">
            <p className="text-[color:var(--tide-deep)]/55">
              Keys must be a matching pair from{" "}
              <code className="text-xs">npx web-push generate-vapid-keys</code>.
              Saving here overrides broken Vercel env until you fix Production
              there too.
            </p>
            <label className="block space-y-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-[color:var(--tide-deep)]/55">
                Public key
              </span>
              <textarea
                name="publicKey"
                required
                rows={2}
                value={publicKey}
                onChange={(e) => setPublicKey(e.target.value)}
                className="tide-input w-full font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-[color:var(--tide-deep)]/55">
                Private key
              </span>
              <textarea
                name="privateKey"
                required
                rows={2}
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
                className="tide-input w-full font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <input
              type="hidden"
              name="subject"
              value="mailto:noreply@rowgon.com"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={pending}
                className="tide-btn-secondary disabled:opacity-60"
              >
                {pending ? "Saving…" : "Save matching keys"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={onRotateKeys}
                className="tide-btn-secondary disabled:opacity-60"
              >
                {pending ? "Working…" : "Rotate to a fresh pair"}
              </button>
            </div>
          </form>
        </details>
        ) : null}

        {message ? (
          <p className="rounded-lg bg-[#3DBEAB]/15 px-3 py-2 text-[color:var(--tide-deep)]">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-lg bg-[#E85D4C]/12 px-3 py-2 text-[#9b2f22]">
            {error}
          </p>
        ) : null}
    </div>
  );
}
