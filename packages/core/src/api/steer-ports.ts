/**
 * FB-49 P4, FB-94: the shapes of the core's control port (`steer-control.ts`) and of the listing
 * services behind the composer and the launch form. What travels to a plugin is the provider
 * protocol's.
 */
import type {
  EffortLevel,
  PermissionMode,
  ProjectModels,
  SessionCommands,
} from "@agent-hub/contract";
import type { SessionPlace } from "@agent-hub/contract/provider/v2";

// --- launch and continue -----------------------------------------------------------------------------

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

export type LaunchOutcome =
  | { ok: true; sessionId: string; firstUuid: string | null }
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

// --- messages -----------------------------------------------------------------------------

export type SendOrigin = "user" | "watchdog";

/** A channel took the request. */
export interface SendAccepted {
  ok: true;
  delivery: "host" | "plugin";
  messageId: string | null;
  /** FB-94: the agent's own id of the delivered message. */
  agentMessageId?: string;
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
