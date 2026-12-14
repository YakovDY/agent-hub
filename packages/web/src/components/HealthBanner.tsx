import type { Health, RemoteHealth, Session } from "@agent-hub/contract";
import { useState } from "react";
import { t } from "../i18n/uk.ts";
import type { Toast } from "./ToastStack.tsx";

/** No hook for this long while sessions are live means the hooks are probably not installed. */
export const NO_HOOK_MS = 10 * 60_000;

export interface HealthBannerProps {
  health: Health;
  sessions: readonly Session[];
  /** `core.startedAt` of the snapshot: a core that just started has not missed hooks yet. */
  coreStartedAt: string | null;
  now: number;
}

/**
 * True when sessions are live but the core has received no hook for `NO_HOOK_MS`, counted
 * from the later of the last hook and the core's start. It only compares times the core sent.
 */
export function hooksSilent(
  health: Health,
  sessions: readonly Session[],
  coreStartedAt: string | null,
  now: number,
): boolean {
  if (!sessions.some((session) => session.live)) return false;
  const times = [health.lastHookAt, coreStartedAt]
    .map((value) => (value === null ? Number.NaN : Date.parse(value)))
    .filter((value) => Number.isFinite(value));
  if (times.length === 0) return false;
  return now - Math.max(...times) > NO_HOOK_MS;
}

const REASON_TEXT: Record<NonNullable<RemoteHealth["reason"]>, () => string> = {
  cliMissing: () => t("banner.remoteDown.cliMissing"),
  notRunning: () => t("banner.remoteDown.notRunning"),
  serveMissing: () => t("banner.remoteDown.serveMissing"),
  funnelOn: () => t("banner.remoteDown.funnelOn"),
  unreadable: () => t("banner.remoteDown.unreadable"),
};

/** A command in `<code>` with a button that copies it (FB-65). */
function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <code>{command}</code>{" "}
      <button
        type="button"
        className="toast-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(() => setCopied(true));
        }}
      >
        {copied ? t("banner.copied") : t("banner.copy")}
      </button>
    </>
  );
}

/**
 * FB-65: the remote-access toast, or null while the tunnel is fine, not configured or not yet
 * checked. The key is stable, so a closed toast stays closed until the check passes and fails again.
 */
export function remoteToast(remote: RemoteHealth | undefined): Toast | null {
  if (remote === undefined || remote.state !== "down" || remote.reason === null) return null;
  return {
    key: "remote-down",
    tone: "warn",
    title: t("banner.remoteDown.title"),
    body: (
      <>
        {REASON_TEXT[remote.reason]()}
        {remote.fix !== null && (
          <>
            {" "}
            <CopyCommand command={remote.fix} />
          </>
        )}
      </>
    ),
    sticky: true,
    attrs: { "data-banner": "remote-down" },
  };
}

/**
 * The health notices as toasts (FB-25): shown while the core's `claude agents --json` polls
 * fail, or while sessions are live and no hook has arrived for 10 minutes.
 */
export function healthToasts({ health, sessions, coreStartedAt, now }: HealthBannerProps): Toast[] {
  const toasts: Toast[] = [];
  if (health.agentsPoll === "failing") {
    toasts.push({
      key: "agents-poll-failing",
      tone: "error",
      title: t("banner.pollFailing.title"),
      body: (
        <>
          {t("banner.pollFailing.before")}
          <code>claude agents --json</code>
          {t("banner.pollFailing.after")}
        </>
      ),
      sticky: true,
      attrs: { "data-banner": "agents-poll-failing" },
    });
  }
  if (hooksSilent(health, sessions, coreStartedAt, now)) {
    toasts.push({
      key: "no-hooks",
      tone: "warn",
      title: t("banner.noHooks.title"),
      body: (
        <>
          {t("banner.noHooks.before")}
          <code>agent-hub install</code>
          {t("banner.noHooks.after")}
        </>
      ),
      sticky: true,
      attrs: { "data-banner": "no-hooks" },
    });
  }
  const remote = remoteToast(health.remote);
  if (remote !== null) toasts.push(remote);
  return toasts;
}
