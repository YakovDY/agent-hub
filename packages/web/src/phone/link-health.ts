import { useSyncExternalStore } from "react";
import type { EventSocket, SocketStatus } from "../api/events.ts";
import { events, useRoster } from "../app-state.ts";
import { formatTimeSeconds } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import type { RosterPhase } from "../state/roster.ts";

/** What link health needs from the socket (a fake in tests). */
export interface LinkSocket {
  getStatus(): SocketStatus;
  getLastFrameAt(): number | null;
  checkNow(): void;
}

interface Target {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/**
 * Back to the foreground or back online: ping now instead of waiting out the 60 s silence
 * (AD-77). Returns the remover.
 */
export function watchLink({
  socket,
  doc = document,
  win = window,
}: {
  socket: Pick<LinkSocket, "checkNow">;
  doc?: Target & { visibilityState: string };
  win?: Target;
}): () => void {
  const onVisible = () => {
    if (doc.visibilityState === "visible") socket.checkNow();
  };
  const onOnline = () => socket.checkNow();
  doc.addEventListener("visibilitychange", onVisible);
  win.addEventListener("online", onOnline);
  return () => {
    doc.removeEventListener("visibilitychange", onVisible);
    win.removeEventListener("online", onOnline);
  };
}

export interface LinkView {
  live: boolean;
  banner: string | null;
}

/** Live only while both the socket and the roster are live; else the banner says why. */
export function linkView(
  status: SocketStatus,
  phase: RosterPhase,
  lastFrameAt: number | null,
): LinkView {
  const live = status === "live" && phase === "live";
  if (live) return { live, banner: null };
  if (status === "live") return { live, banner: t("link.catchingUp") };
  if (lastFrameAt === null) return { live, banner: t("link.connecting") };
  return {
    live,
    banner: t("link.unreachable", { time: formatTimeSeconds(lastFrameAt) }),
  };
}

/**
 * Resolves true once the socket is live with a frame newer than `since`, false after
 * `timeoutMs` (default 120 s).
 */
export function waitForLink(
  socket: Pick<LinkSocket, "getStatus" | "getLastFrameAt" | "checkNow">,
  since: number,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<boolean> {
  const { timeoutMs = 120_000, pollMs = 500 } = options;
  // A failed request on a still-live socket: ping now instead of waiting out the 60 s silence.
  socket.checkNow();
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const last = socket.getLastFrameAt();
      if (socket.getStatus() === "live" && last !== null && last > since) {
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(check, pollMs);
    };
    check();
  });
}

/** The phone's link state, re-rendering on status changes and roster updates. */
export function useLink(socket: EventSocket = events): LinkView {
  const status = useSyncExternalStore(socket.subscribeStatus, socket.getStatus);
  const { phase } = useRoster();
  return linkView(status, phase, socket.getLastFrameAt());
}

/** `waitForLink` on the app's socket, for `sendAcrossDrops`. */
export function waitForAppLink(since: number): Promise<boolean> {
  return waitForLink(events, since);
}
