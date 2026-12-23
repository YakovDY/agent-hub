/**
 * FB-49 P4: the steer ports. The steer commands (`steer-commands.ts`) and the API context talk to
 * Claude's launcher, message sender, host links, Swttch send path and listing services through
 * these structural types, so the core compiles without the Claude package (which depends on the
 * core, never the reverse). The declarations moved here from `provider-claude` unchanged; the
 * package re-exports them. P5/P6 replace the ports with gateway operations and delete this file.
 */
import type {
  EffortLevel,
  PermissionMode,
  ProjectModels,
  SessionCommands,
} from "@agent-hub/contract";
import type { SessionPlace } from "@agent-hub/contract/provider/v2";
import type { AckFrame, HostCommandFrame } from "@agent-hub/session-host/protocol";
import type { PendingAnswer } from "../domain/metrics/answers.ts";

/** A model alias or id as Claude Code takes it (`opus`, `claude-opus-4-8`, `opus[1m]`); FB-68. */
export const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

// --- launcher -----------------------------------------------------------------------------

export interface LaunchInput {
  projectId: string;
  prompt: string;
  /** FB-62: staged upload ids of the first message. */
  attachments?: readonly string[] | undefined;
  title?: string | undefined;
  permissionMode?: PermissionMode | undefined;
  model?: string | undefined;
  effort?: EffortLevel | undefined;
  /** FB-83 R5: the API command behind it, passed to the plugin. */
  commandId?: string | undefined;
}

/** The pending answer entry of an accepted launch; the caller commits or aborts it (AD-46). */
export interface LaunchAnswer {
  pending: PendingAnswer;
  kind: "launch" | "continue";
  sdkUuid: string | null;
  projectId: string;
}

export type LaunchOutcome =
  | { ok: true; sessionId: string; firstUuid: string | null; answer?: LaunchAnswer }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export interface ContinueInput {
  sessionId: string;
  /** The continued session's first message (the user's text only, AD-20). */
  text: string;
  /** FB-62: upload ids of the first message. */
  attachments?: readonly string[] | undefined;
  permissionMode?: PermissionMode | undefined;
  /** FB-94: where the hub found the session, for one the provider no longer holds. */
  at?: SessionPlace | undefined;
  /** FB-7 part 2: release an idle plugin-held session first (no-op for any other session). */
  takeOver?: boolean | undefined;
  /** FB-72: the model of the continued run (default: the one the transcript recorded). */
  model?: string | undefined;
  /** FB-72: the effort of the continued run; default: the one the hub stored for the session. */
  effort?: EffortLevel | undefined;
  /** FB-72: the device that asked (recorded with an effort switch). */
  deviceId?: string | null | undefined;
  /** FB-83 R5: the API command behind it, passed to the plugin. */
  commandId?: string | undefined;
}

export interface LauncherPort {
  launch(input: LaunchInput): Promise<LaunchOutcome>;
  continue(input: ContinueInput): Promise<LaunchOutcome>;
}

// --- host links and the plugin route ------------------------------------------------------

/** The answer to a command: the host's ack, or no answer (timeout or link down). */
export type CommandResult =
  | { kind: "ack"; ack: AckFrame }
  | { kind: "failed"; why: "timeout" | "closed" };

/** A command without its id (the link assigns one). */
export type HostCommand = HostCommandFrame extends infer F
  ? F extends { id: string }
    ? Omit<F, "id">
    : never
  : never;

/** One session's host link, as far as the steer commands use it. */
export interface HostLinkPort {
  readonly hostVersion: string | null;
  /** FB-110: `ready.bypassAllowed`; absent or false: the host was not launched in bypass. */
  readonly bypassAllowed?: boolean;
  command(frame: HostCommand, timeoutMs?: number): Promise<CommandResult>;
}

export type ControlRequest =
  | { action: "send_message"; text: string; messageUuid: string }
  | { action: "interrupt" }
  // FB-72: switches the CLI's model (verified on a live session, spikes/fb72-probe finding 4c).
  | { action: "set_model"; model: string }
  // FB-110: switches the CLI's permission mode (Swttch writes the SDK's own control request).
  | { action: "set_permission_mode"; mode: string }
  // FB-7 part 2 ("Continue in hub"): `activity` reads the route's own idle/running/awaiting and
  // `release` asks the holder to end its CLI at a turn boundary. The hub never sets `interrupt`.
  | { action: "activity" }
  | { action: "release"; interrupt: false }
  // E03 story 4 (AD-56): answers one held tool prompt. Allow carries the tool's own input (a
  // question's with `answers`); deny the reason. Called only for a paired device's answer.
  | {
      action: "answer_tool";
      toolUseId: string;
      approved: true;
      updatedInput: Record<string, unknown>;
    }
  | { action: "answer_tool"; toolUseId: string; approved: false; reason: string };

/**
 * `busy`: 409 "not accepting input"; `not_holding`: 404 "holds no process"; `status`: any
 * other non-2xx; `refused`: the connection failed (closed port, redirect); `timeout`.
 */
export type ControlFailure = "busy" | "not_holding" | "status" | "refused" | "timeout";

/** `activity` is set for the `activity` action only: the route's reply, `null` if unreadable. */
export type ControlResult =
  | { ok: true; activity?: string | null }
  | { ok: false; kind: ControlFailure; status?: number };

export type PluginSendResult = ControlResult | { ok: false; kind: "missing" | "failing" };

/** The session a `send` is for: its entry is found by `pid` when known, else by `sessionId`. */
export interface PluginSendTarget {
  sessionId: string;
  pid: number | null;
}

/**
 * The Swttch registry adapter's send path (the only caller of the control route, C6) and its
 * rescan (after a route's 404).
 */
export interface PluginChannel {
  send(target: PluginSendTarget, request: ControlRequest): Promise<PluginSendResult>;
  rescan(): Promise<unknown>;
}

// --- message sender -----------------------------------------------------------------------

export type RouteCommand = "sendMessage" | "interrupt" | "stop" | "setModel" | "setPermissionMode";

export type SendOrigin = "user" | "watchdog";

/** A channel took the request. */
export interface SendAccepted {
  ok: true;
  delivery: "host" | "plugin";
  messageId: string | null;
}

/** A refusal in the command shape (HTTP status and closed-list code). */
export interface SendRefused {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export type SendOutcome = SendAccepted | SendRefused;

export type ChannelTarget =
  | { ok: true; channel: "host"; link: HostLinkPort }
  | { ok: true; channel: "plugin"; pid: number | null }
  | SendRefused;

export interface SenderPort {
  channelFor(command: RouteCommand, sessionId: string): ChannelTarget;
  viaPlugin(
    sessionId: string,
    pid: number | null,
    request: ControlRequest,
    messageId: string | null,
  ): Promise<SendOutcome>;
  send(input: {
    sessionId: string;
    text: string;
    origin?: SendOrigin;
    deviceId?: string | null;
    /** FB-62: upload ids; the core composes the paths into the text. */
    attachments?: readonly string[];
    /** P6: the id the core minted for this message; default: the sender mints one. */
    messageId?: string;
  }): Promise<SendOutcome>;
}

// --- listing services ---------------------------------------------------------------------

export interface ListingOptions {
  refresh?: boolean;
  provider?: string;
  trusted?: boolean;
  /** FB-83 R7: a computer's project only: which of its agents. */
  agent?: string;
  /** FB-83 R7: a computer's project only: the session whose agent is meant (the core's id). */
  sessionId?: string;
}

export interface SessionCommandsPort {
  get(sessionId: string): Promise<SessionCommands | null>;
  /** `refresh` (FB-84): a user's retry lists again at once, past the back-off. */
  getByCwd(cwd: string, options?: ListingOptions): Promise<SessionCommands>;
}

export interface ProjectModelsPort {
  /** `provider` (FB-49 P14): whose list; absent is Claude's. */
  /**
   * `trusted` (FB-95): the core's own records say the user trusts the folder, so the plugin may
   * load the project's own settings; absent: it decides by its own records.
   */
  get(cwd: string, options?: ListingOptions): Promise<ProjectModels>;
}
