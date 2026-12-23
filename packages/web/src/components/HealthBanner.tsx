import type {
  CoreOs,
  Health,
  ProviderInfo,
  ProviderNotice,
  RemoteHealth,
  Session,
} from "@agent-hub/contract";
import { Fragment, type ReactNode, useState } from "react";
import { t } from "../i18n/uk.ts";
import { providerText } from "../providers/capabilities.ts";
import {
  hooksSilent,
  LEGACY_CLAUDE,
  legacyNotices,
  NO_HOOK_MS,
} from "../providers/legacy-claude.ts";
import type { Toast } from "./ToastStack.tsx";

export interface HealthBannerProps {
  health: Health;
  sessions: readonly Session[];
  /** `core.startedAt` of the snapshot: a core that just started has not missed hooks yet. */
  coreStartedAt: string | null;
  now: number;
  /**
   * The snapshot's providers (FB-49): each one's `notices` become toasts. Null or absent: a core
   * without providers, whose notices are derived from `health` as before (legacy mode).
   */
  providers?: readonly ProviderInfo[] | null;
  /** The system of the core's computer (FB-112); null or absent: an older core did not say. */
  os?: CoreOs | null;
}

export { hooksSilent, NO_HOOK_MS };

type ReasonText = (os: CoreOs | null, fix: string | null) => string;

/** "Mac" only for a core that says it runs on one; WSL gets words of its own (FB-112). */
const REASON_TEXT: Record<NonNullable<RemoteHealth["reason"]>, ReasonText> = {
  cliMissing: (os) => {
    if (os === "macos") return t("banner.remoteDown.cliMissing");
    if (os === "wsl") return t("banner.remoteDown.cliMissing.wsl");
    return t("banner.remoteDown.cliMissing.computer");
  },
  notRunning: (os, fix) => {
    if (os === "macos") return t("banner.remoteDown.notRunning");
    // The core names `tailscale.exe` when it uses the Tailscale of Windows, not the distro's own.
    if (os === "wsl" && fix?.startsWith("tailscale.exe")) {
      return t("banner.remoteDown.notRunning.wsl");
    }
    return t("banner.remoteDown.notRunning.computer");
  },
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
export function remoteToast(
  remote: RemoteHealth | undefined,
  os: CoreOs | null = null,
): Toast | null {
  if (remote === undefined || remote.state !== "down" || remote.reason === null) return null;
  return {
    key: "remote-down",
    tone: "warn",
    title: t("banner.remoteDown.title"),
    body: (
      <>
        {(REASON_TEXT[remote.reason] ?? REASON_TEXT.unreadable)(os, remote.fix)}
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

/** The words of a body with `code` spans: `` `x` `` becomes <code>x</code>. */
function withCode(text: string): ReactNode {
  return text.split("`").map((part, at) =>
    // Odd segments sit between a pair of backticks.
    at % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the segments are static per render
      <code key={at}>{part}</code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the segments are static per render
      <Fragment key={at}>{part}</Fragment>
    ),
  );
}

/**
 * FB-49 (AD-114): one provider notice as a toast. The title is the provider's text under the
 * notice code (the code itself when it has none), the body its text under `<code>.body`; a
 * backtick span in the body is shown as code. Sticky: it lasts while the notice is active.
 */
export function noticeToast(provider: ProviderInfo, notice: ProviderNotice): Toast {
  const args = notice.args;
  const title = providerText(provider, notice.code, args) ?? notice.code;
  const body = providerText(provider, `${notice.code}.body`, args);
  return {
    key: `notice:${provider.id}:${notice.code}`,
    tone: notice.tone,
    title,
    ...(body !== null ? { body: withCode(body) } : {}),
    sticky: true,
    attrs: { "data-banner": notice.code },
  };
}

/**
 * FB-107: the one provider notice the phone shows too: a hub without hooks gets no permission
 * requests, which is what a phone is for.
 */
export function hooksOffToasts(providers: readonly ProviderInfo[] | null | undefined): Toast[] {
  return (providers ?? []).flatMap((provider) =>
    provider.notices
      .filter((notice) => notice.code === "hooks-off")
      .map((notice) => noticeToast(provider, notice)),
  );
}

/**
 * The health notices as toasts (FB-25, FB-49): every active notice of every provider, and the
 * remote-access toast. A core without providers gets today's two notices derived from `health`:
 * the session poll failing, and live sessions with no hook for 10 minutes.
 */
export function healthToasts({
  health,
  sessions,
  coreStartedAt,
  now,
  providers = null,
  os = null,
}: HealthBannerProps): Toast[] {
  const toasts: Toast[] = [];
  if (providers === null) {
    for (const notice of legacyNotices(health, sessions, coreStartedAt, now)) {
      toasts.push(noticeToast(LEGACY_CLAUDE, notice));
    }
  } else {
    for (const provider of providers) {
      for (const notice of provider.notices) toasts.push(noticeToast(provider, notice));
    }
  }
  const remote = remoteToast(health.remote, os);
  if (remote !== null) toasts.push(remote);
  return toasts;
}
