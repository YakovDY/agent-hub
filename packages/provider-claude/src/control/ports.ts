/**
 * The plugin's own ports between its control parts: the launcher, the message sender, the host
 * links and the Swttch control route. What a launch, continue or message takes is what the hub's
 * op carries (FB-94).
 */
import type { EffortLevel, PermissionMode } from "@agent-hub/contract";
import type { DeliveredAttachment, SessionPlace } from "@agent-hub/contract/provider/v2";
import type {
  SendOrigin,
  SendOutcome,
  SendRefused,
} from "@agent-hub/core/internal/api/steer-ports";
import type { AckFrame, HostCommandFrame } from "@agent-hub/session-host/protocol";

export type {
  SendAccepted,
  SendOrigin,
  SendOutcome,
  SendRefused,
} from "@agent-hub/core/internal/api/steer-ports";

/** A model alias or id as Claude Code takes it (`opus`, `claude-opus-4-8`, `opus[1m]`); FB-68. */
export const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

// --- launcher -----------------------------------------------------------------------------

/** What the first message of a launch or continue, or a message, brings besides its text. */
export interface Delivered {
  /** The files, by absolute path inside the hub's upload store. */
  attachments?: readonly DeliveredAttachment[] | undefined;
  /** The session's own folder of the upload store. */
  sessionUploads?: string | undefined;
  /** The hub's id of the message. */
  hubMessageId?: string | undefined;
}

export interface LaunchInput extends Delivered {
  projectId: string;
  /** The id the hub proposes for the session; absent: a fresh one. */
  sessionId?: string | undefined;
  prompt: string;
  title?: string | undefined;
  permissionMode?: PermissionMode | undefined;
  model?: string | undefined;
  effort?: EffortLevel | undefined;
}

export interface ContinueInput extends Delivered {
  sessionId: string;
  /** The continued session's first message (the user's text only, AD-20). */
  text: string;
  permissionMode?: PermissionMode | undefined;
  /** FB-94: where the hub found the session, for one the provider no longer holds. */
  at?: SessionPlace | undefined;
  /** FB-7 part 2: release an idle plugin-held session first (no-op for any other session). */
  takeOver?: boolean | undefined;
  /** FB-72: the model of the continued run (default: the one the transcript recorded). */
  model?: string | undefined;
  /** FB-72: the effort of the continued run (the hub sends the one it has stored). */
  effort?: EffortLevel | undefined;
}

/**
 * `firstUuid`: the CLI's id of the first message. A failure with `details.delivered` had handed
 * that message over all the same.
 */
export type LaunchOutcome = { ok: true; sessionId: string; firstUuid: string | null } | SendRefused;

export interface LauncherPort {
  launch(input: LaunchInput): Promise<LaunchOutcome>;
  continue(input: ContinueInput): Promise<LaunchOutcome>;
}

export interface MessageInput extends Delivered {
  sessionId: string;
  text: string;
  origin?: SendOrigin;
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
  send(input: MessageInput): Promise<SendOutcome>;
}
