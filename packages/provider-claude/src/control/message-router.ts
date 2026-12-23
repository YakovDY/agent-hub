/**
 * The message router (AD-40, concretises spine AD-9): the host rows (story 2.2), the
 * `unsupported` rows for sessions without a channel, not live, `steer.continue` (story 2.4: not
 * live and no registry entry; the launcher's guard checks the rest in one step) and the plugin
 * rows (story 2.5: the Swttch control route, only for actions its `capabilities` lists).
 * `steerOf` is published on every session (the roster's wire form); `route` decides a
 * command's channel or rejection. Pure: no I/O.
 */

import type { SessionRecord } from "@agent-hub/contract";
import { ErrorCodes, type SteerCapabilities } from "@agent-hub/contract";
import { hostTakesSettings } from "@agent-hub/session-host/protocol";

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
  /** FB-72: `ready.hostVersion` of the linked host (0.3.0 takes `set_model`/`set_effort`). */
  hostVersion?: string | null;
}

type SteerInput = Pick<SessionRecord, "live" | "holder" | "origin" | "state"> & {
  /** Absent means `claude`. */
  provider?: string;
};

/**
 * The plugin control route of a plugin-held session, from the last registry signal (story
 * 2.5): `ok` with the listed actions, or `pending` / `failing` / `missing`. Undefined = missing.
 */
export interface PluginRoute {
  state: "ok" | "pending" | "failing" | "missing";
  actions: readonly string[];
  /** The Swttch version its entry's path names (the `answer_tool` pin); absent = unknown. */
  version?: string | null;
  /** FB-7 part 2: the backend passes the full pin (0.39.x, every pinned action). */
  pinned?: boolean;
}

const WORKING = new Set(["working", "waiting"]);

/** `reason` for a live session with no channel (holder `none`). */
function noneReason(record: SteerInput): string {
  if (record.origin === "background") return "background_session";
  // A hub-launched session whose host the core cannot reach (e.g. after a core restart).
  if (record.origin === "hub") return "host_unreachable";
  return "terminal_session";
}

const NOTHING = {
  message: false,
  interrupt: false,
  continue: false,
  stop: false,
  takeOver: false,
} as const;

/** The route lists `action` (its last `capabilities` answered and named it). */
function listed(plugin: PluginRoute | undefined, action: string): boolean {
  return plugin?.state === "ok" && plugin.actions.includes(action);
}

/** Why a plugin-held session cannot take a command: the route fails, or offers no such action. */
function pluginReason(plugin: PluginRoute | undefined): string {
  return plugin?.state === "failing" ? "plugin_route_failing" : "plugin_route_missing";
}

/**
 * FB-72: the IDE plugin's `set_model` body is verified on a live session (spikes/fb72-probe,
 * finding 4c: `{sessionId, action: "set_model", model}`, answer `{ok:true}`). A plugin-held
 * session whose route lists `set_model` switches its model; there is no effort action.
 */
export const PLUGIN_SET_MODEL_VERIFIED = true;

type SettingsSteer = Pick<SteerCapabilities, "model" | "effort" | "settingsReason">;

type ModeSteer = Pick<SteerCapabilities, "permissionMode" | "permissionModeReason">;

/**
 * FB-110: whether the permission mode can be switched. Every host takes `set_permission_mode`; a
 * not-live session that `continue` would resume carries the choice into the continued run; the
 * IDE plugin's route only when it lists the action.
 */
function permissionModeOf(
  record: SteerInput,
  view: HostView | undefined,
  registryListed: boolean,
  plugin: PluginRoute | undefined,
): ModeSteer {
  const no = (permissionModeReason: string): ModeSteer => ({
    permissionMode: false,
    permissionModeReason,
  });
  const yes: ModeSteer = { permissionMode: true, permissionModeReason: null };
  if (!record.live) return registryListed ? no("plugin_no_set_permission_mode") : yes;
  if (record.holder === "host") return view?.linked ? yes : no("host_unreachable");
  if (record.holder === "plugin") {
    if (plugin?.state === "failing") return no("plugin_route_failing");
    return listed(plugin, "set_permission_mode") ? yes : no("plugin_no_set_permission_mode");
  }
  return no(noneReason(record));
}

/**
 * FB-72: whether the model and the effort can be switched (design matrix §3.1). A not-live
 * session that `continue` would resume carries the choice into the continued run.
 */
function settingsOf(
  record: SteerInput,
  view: HostView | undefined,
  registryListed: boolean,
  plugin: PluginRoute | undefined,
): SettingsSteer {
  const no = (settingsReason: string): SettingsSteer => ({
    model: false,
    effort: false,
    settingsReason,
  });
  if (!record.live) {
    return registryListed
      ? no("plugin_no_set_model")
      : { model: true, effort: true, settingsReason: null };
  }
  if (record.holder === "host") {
    if (!view?.linked) return no("host_unreachable");
    return hostTakesSettings(view.hostVersion)
      ? { model: true, effort: true, settingsReason: null }
      : no("host_too_old");
  }
  if (record.holder === "plugin") {
    if (plugin?.state === "failing") return no("plugin_route_failing");
    if (PLUGIN_SET_MODEL_VERIFIED && listed(plugin, "set_model")) {
      return { model: true, effort: false, settingsReason: "plugin_no_effort" };
    }
    return no("plugin_no_set_model");
  }
  return no(noneReason(record));
}

/**
 * The router table for one session (Design Notes, story 2.2). `registryListed`: the last
 * Swttch registry signal lists the session's id (a plugin process may hold it), so continue is
 * refused (AD-42). `plugin`: the session's control route when the plugin holds it (story 2.5).
 */
export function steerOf(
  record: SteerInput,
  view: HostView | undefined,
  registryListed = false,
  plugin?: PluginRoute,
): SteerCapabilities {
  return inSchemaOrder({
    ...messageSteerOf(record, view, registryListed, plugin),
    ...settingsOf(record, view, registryListed, plugin),
    ...permissionModeOf(record, view, registryListed, plugin),
  });
}

/** `SteerCapabilities` keys in the contract schema's order (the order a v2 event carries them in). */
const STEER_KEYS = [
  "message",
  "interrupt",
  "continue",
  "stop",
  "takeOver",
  "model",
  "effort",
  "settingsReason",
  "permissionMode",
  "permissionModeReason",
  "reason",
] as const;

/**
 * P4b-2a: the wire's `steer` in schema key order, so it is byte-identical after a round trip
 * through a `session.batch` (the contract schema re-orders keys). Same keys and values.
 */
function inSchemaOrder(steer: SteerCapabilities): SteerCapabilities {
  const ordered: Record<string, unknown> = {};
  for (const key of STEER_KEYS) if (key in steer) ordered[key] = steer[key];
  return ordered as unknown as SteerCapabilities;
}

function messageSteerOf(
  record: SteerInput,
  view: HostView | undefined,
  registryListed: boolean,
  plugin: PluginRoute | undefined,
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
        takeOver: false,
        reason: null,
      };
    }
    return { ...NOTHING, reason: "host_unreachable" };
  }
  if (record.holder === "plugin") {
    if (plugin?.state === "failing") return { ...NOTHING, reason: "plugin_route_failing" };
    const message = listed(plugin, "send_message");
    return {
      message,
      // FB-7 part 2: "Continue in hub" is offered for an idle session on a pinned route only.
      takeOver: record.state === "idle" && listed(plugin, "release") && plugin?.pinned === true,
      interrupt: listed(plugin, "interrupt") && WORKING.has(record.state),
      continue: false,
      stop: false,
      reason: message ? null : "plugin_route_missing",
    };
  }
  return { ...NOTHING, reason: noneReason(record) };
}

export type RouteCommand = "sendMessage" | "interrupt" | "stop" | "setModel" | "setPermissionMode";

export type Route =
  | { ok: true; channel: "host" | "plugin" }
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
  plugin?: PluginRoute,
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
  if (record.provider !== undefined && record.provider !== "claude") {
    return refuse(422, ErrorCodes.unsupported, "The hub only watches this session.", {
      reason: "watch_only",
    });
  }
  if (!record.live) {
    return refuse(409, ErrorCodes.sessionNotLive, "The session is not running.");
  }
  const steer = steerOf(record, view, false, plugin);
  if (command === "setModel") {
    if (steer.model === true && record.holder === "host" && view?.linked) {
      return { ok: true, channel: "host" };
    }
    // FB-72: a plugin-held session whose healthy route lists `set_model` (finding 4c).
    if (steer.model === true && record.holder === "plugin") {
      return { ok: true, channel: "plugin" };
    }
    if (record.holder === "host" && !view?.linked) {
      return refuse(502, ErrorCodes.channelFailed, "The session host is not reachable.");
    }
    return refuse(422, ErrorCodes.unsupported, "This session's model cannot be switched here.", {
      reason: steer.settingsReason ?? "terminal_session",
    });
  }
  if (command === "setPermissionMode") {
    if (steer.permissionMode === true) {
      return { ok: true, channel: record.holder === "plugin" ? "plugin" : "host" };
    }
    if (record.holder === "host") {
      return refuse(502, ErrorCodes.channelFailed, "The session host is not reachable.");
    }
    return refuse(422, ErrorCodes.unsupported, "This session's mode cannot be switched here.", {
      reason: steer.permissionModeReason ?? "terminal_session",
    });
  }
  if (record.holder === "host" && view?.linked) {
    if (command === "interrupt" && !steer.interrupt) {
      return refuse(409, ErrorCodes.sessionNotWorking, "The session is not working.");
    }
    return { ok: true, channel: "host" };
  }
  if (record.holder === "plugin" && plugin?.state !== "failing") {
    const action = command === "sendMessage" ? "send_message" : "interrupt";
    if (listed(plugin, action)) {
      if (command === "interrupt" && !WORKING.has(record.state)) {
        return refuse(409, ErrorCodes.sessionNotWorking, "The session is not working.");
      }
      return { ok: true, channel: "plugin" };
    }
  }
  if (record.holder === "plugin") {
    return refuse(422, ErrorCodes.unsupported, "The IDE plugin offers no channel for this.", {
      reason: pluginReason(plugin),
    });
  }
  return refuse(422, ErrorCodes.unsupported, "The hub has no channel to this session.", {
    reason: steer.reason,
  });
}
