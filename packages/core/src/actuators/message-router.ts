/**
 * The message router (AD-40, concretises spine AD-9), story 2.2 scope: the host rows, the
 * `unsupported` rows for sessions without a channel, and not live. `steerOf` is published on
 * every session (the roster's wire form); `route` decides a command's channel or rejection.
 * Pure: no I/O. Story 2.4 adds `steer.continue` (not live and no registry entry; the
 * launcher's guard checks the rest in one step), story 2.5 the plugin route.
 */
import { ErrorCodes, type SteerCapabilities } from "@agent-hub/contract";
import type { SessionRecord } from "../store/sessions.ts";

/** What the roster knows about a session's host (memory only). */
export interface HostView {
  /** The launcher is starting a host for this session (P1′ applies before HL1). */
  expected: boolean;
  /** HL1 seen and no HL4 since: a host holds the session. */
  held: boolean;
  /** The core has a live link to that host. */
  linked: boolean;
  /** Launch title (kept by the hub). */
  title: string | null;
  projectId: string | null;
  hostPid: number | null;
  claudePid: number | null;
  /** `ready.origin` was `continue`: the host resumed the session (AD-42). */
  continued: boolean;
  /**
   * HL6: the PID of another live process running this host-held session (a second writer),
   * or null. Cleared when that process is gone.
   */
  secondWriterPid: number | null;
  /** Monotonic time `secondWriterPid` was set (a poll that started earlier cannot clear it). */
  secondWriterAtMono: number;
}

type SteerInput = Pick<SessionRecord, "live" | "holder" | "origin" | "state">;

const WORKING = new Set(["working", "waiting"]);

/** `reason` for a live session with no channel (holder `none`). */
function noneReason(record: SteerInput): string {
  if (record.origin === "background") return "background_session";
  // A hub-launched session whose host the core cannot reach (e.g. after a core restart).
  if (record.origin === "hub") return "host_unreachable";
  return "terminal_session";
}

const NOTHING = { message: false, interrupt: false, continue: false, stop: false } as const;

/**
 * The router table for one session (Design Notes, story 2.2). `registryListed`: the last
 * Swttch registry signal lists the session's id (a plugin process may hold it), so continue is
 * refused (AD-42).
 */
export function steerOf(
  record: SteerInput,
  view: HostView | undefined,
  registryListed = false,
): SteerCapabilities {
  if (!record.live) {
    return { ...NOTHING, continue: !registryListed, reason: "not_live" };
  }
  if (record.holder === "host") {
    if (view?.linked) {
      return {
        message: true,
        interrupt: WORKING.has(record.state),
        continue: false,
        stop: true,
        reason: null,
      };
    }
    return { ...NOTHING, reason: "host_unreachable" };
  }
  if (record.holder === "plugin") return { ...NOTHING, reason: "plugin_route_missing" };
  return { ...NOTHING, reason: noneReason(record) };
}

export type RouteCommand = "sendMessage" | "interrupt" | "stop";

export type Route =
  | { ok: true; channel: "host" }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

function refuse(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Route {
  return details
    ? { ok: false, status, code, message, details }
    : { ok: false, status, code, message };
}

/**
 * The channel for `command` on a known session, or why there is none. The caller answers
 * `session_not_found` for an unknown session first.
 */
export function route(
  command: RouteCommand,
  record: SteerInput,
  view: HostView | undefined,
): Route {
  if (command === "stop") {
    if (record.holder !== "host" || !record.live) {
      return refuse(409, ErrorCodes.notHubHeld, "No hub session host holds this session.");
    }
    if (!view?.linked) {
      return refuse(502, ErrorCodes.channelFailed, "The session host is not reachable.");
    }
    return { ok: true, channel: "host" };
  }
  if (!record.live) {
    return refuse(409, ErrorCodes.sessionNotLive, "The session is not running.");
  }
  const steer = steerOf(record, view);
  if (record.holder === "host" && view?.linked) {
    if (command === "interrupt" && !steer.interrupt) {
      return refuse(409, ErrorCodes.sessionNotWorking, "The session is not working.");
    }
    return { ok: true, channel: "host" };
  }
  return refuse(422, ErrorCodes.unsupported, "The hub has no channel to this session.", {
    reason: steer.reason,
  });
}
