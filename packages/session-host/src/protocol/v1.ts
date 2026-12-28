/**
 * Session-host socket protocol v1 (AD-37, AD-44): the frames between the Claude plugin's host-link
 * and one session host, and the spec the launcher writes to the host's stdin. One source of
 * truth for both sides, exported as `@agent-hub/session-host/protocol`. Not part of API v1 (`v1Schemas`): interfaces never see these frames.
 *
 * Transport: a Unix stream socket `<hostsDir>/<sessionId>.sock` (dir 0700, socket 0600) that
 * the host creates and serves; newline-delimited JSON, UTF-8, at most `HOST_MAX_LINE_BYTES`
 * per line; one core connection at a time. On win32 (FB-82 X8) the same frames run over a
 * named pipe, `HostSpec.endpoint`, after a mutual token handshake the transport owns
 * (`@agent-hub/platform/ipc`); the `hello` frame and the protocol version are unchanged. Permission input (`input`) lives in host and core
 * memory only and is never logged (C9).
 */
import {
  EffortLevel,
  INLINE_IMAGE_MAX_BYTES,
  PermissionMode,
  SessionSuggestion,
} from "@agent-hub/contract";
import { z } from "zod";

/** Re-exported: a reader of the frames needs no second import. */
export { EffortLevel };

export const HOST_PROTOCOL_VERSION = 1;
/**
 * FB-62 (additive, no protocol bump): hosts of this `ready.hostVersion` or newer take
 * `MessageFrame.images`, `HostSpec.additionalDirectories` and `set_additional_directories`.
 * An older host drops the unknown fields and answers `bad_frame` to the new command, so the
 * core sends it the text with the file paths only.
 */
export const HOST_UPLOADS_MIN_VERSION = "0.2.0";
/** The largest image the host sends inline (see `INLINE_IMAGE_MAX_BYTES`). */
export const HOST_IMAGE_MAX_BYTES = INLINE_IMAGE_MAX_BYTES;

/**
 * FB-72 (additive, no protocol bump): hosts of this `ready.hostVersion` or newer take
 * `set_model` and `set_effort` and send `settings` frames. An older host answers `bad_frame`,
 * so the core never sends them and reports the switch as unavailable (`host_too_old`).
 */
export const HOST_SETTINGS_MIN_VERSION = "0.3.0";

function versionAtLeast(version: string | null | undefined, minimum: string): boolean {
  const parse = (value: string): number[] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const have = version ? parse(version) : null;
  const need = parse(minimum);
  if (have === null || need === null) return false;
  for (let i = 0; i < 3; i += 1) {
    if ((have[i] ?? 0) !== (need[i] ?? 0)) return (have[i] ?? 0) > (need[i] ?? 0);
  }
  return true;
}

/** True when `version` (`major.minor.patch`) is at least `HOST_UPLOADS_MIN_VERSION`. */
export function hostTakesUploads(version: string | null | undefined): boolean {
  return versionAtLeast(version, HOST_UPLOADS_MIN_VERSION);
}

/** True when `version` is at least `HOST_SETTINGS_MIN_VERSION` (FB-72). */
export function hostTakesSettings(version: string | null | undefined): boolean {
  return versionAtLeast(version, HOST_SETTINGS_MIN_VERSION);
}
/**
 * FB-110 (additive, no protocol bump): hosts of this `ready.hostVersion` or newer report the
 * permission mode in effect (`ready.permissionMode`, `settings.permissionMode`, the switch ack's
 * `detail`) and `ready.bypassAllowed`. An older host takes `set_permission_mode` but names no
 * mode: its `ready.permissionMode` is only the launch's.
 */
export const HOST_PERMISSION_MODE_MIN_VERSION = "0.6.0";

/** True when `version` is at least `HOST_PERMISSION_MODE_MIN_VERSION` (FB-110). */
export function hostTellsPermissionMode(version: string | null | undefined): boolean {
  return versionAtLeast(version, HOST_PERMISSION_MODE_MIN_VERSION);
}

/** Most bytes of one frame line (the newline excluded). */
export const HOST_MAX_LINE_BYTES = 4 * 1024 * 1024;
/** Either side pings this often. */
export const HOST_PING_MS = 25_000;
/** A peer silent this long is dropped (the host keeps running). */
export const HOST_PEER_TIMEOUT_MS = 60_000;
/** The core's first frame (`hello`) must arrive this soon after it connects. */
export const HOST_HELLO_TIMEOUT_MS = 5_000;
/** `stop` waits this long for the SDK to close before the host SIGTERMs its CLI. */
export const HOST_STOP_GRACE_MS = 10_000;
/** `inputPreview` of a permission request: JSON of the input cut to this many UTF-8 bytes. */
export const HOST_PREVIEW_BYTES = 2 * 1024;

/** Host process exit codes. */
export const HostExitCodes = {
  /** Stopped by `stop`, or the agent ended normally. */
  ok: 0,
  /** The CLI or the SDK failed, or the spec was unusable. */
  failure: 1,
  /** An uncaught error. */
  uncaught: 70,
  /** Another host holds this session's socket. */
  locked: 75,
} as const;

/** FB-7: a registry entry whose `owner.argv1` starts with this was written by a session host. */
export const SWTTCH_HOLDER_OWNER_PREFIX = "agent-hub-host ";

/**
 * The Swttch 0.39 control-route actions (read from its source): a backend that lists all of
 * them, on a 0.39.x path, is the series the host's holder route was built against (FB-7).
 */
export const SWTTCH_PINNED_ACTIONS = [
  "interrupt",
  "send_message",
  "answer_tool",
  "activity",
  "set_model",
  "set_permission_mode",
  "rename",
  "start_session",
  "await_turn_end",
  "release",
] as const;

/** The socket file of a session's host. */
export function hostSocketName(sessionId: string): string {
  return `${sessionId}.sock`;
}

/** Session ids the hub launches (UUIDs) and accepts for socket names. */
export const HostSessionId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

const Time = z.iso.datetime({ precision: 3 });

/**
 * The launcher's spec, written to the host's stdin as one JSON line, then stdin closes.
 * Nothing secret: the host reads its token from `tokenPath`.
 */
export const HostSpec = z.object({
  v: z.literal(HOST_PROTOCOL_VERSION),
  sessionId: HostSessionId,
  mode: z.enum(["launch", "continue"]),
  /** Registered project root (absolute realpath). */
  projectRoot: z.string().min(1),
  /** The agent's working directory: the project root for a launch. */
  cwd: z.string().min(1),
  permissionMode: PermissionMode.optional(),
  model: z.string().min(1).max(100).optional(),
  /** FB-68: passed to the SDK `effort` option (the CLI `--effort` flag). */
  effort: EffortLevel.optional(),
  title: z.string().min(1).max(200).optional(),
  /** Absolute path of the `claude` binary (or a bare name found on `PATH`). */
  claudeBin: z.string().min(1),
  hostsDir: z.string().min(1),
  tokenPath: z.string().min(1),
  /** Idle stop after this many minutes (0 = never; AD-39). */
  idleStopMin: z.number().int().min(0),
  /** Directory of `host-<sessionId>-YYYY-MM-DD.jsonl`. */
  logDir: z.string().min(1),
  /** The core runs with `AGENT_HUB_DEV=1`; only then is `devMcpServers` used. */
  coreDev: z.boolean().default(false),
  /** Dev and test only: passed to the SDK `mcpServers` option when `coreDev`. */
  devMcpServers: z.record(z.string(), z.unknown()).optional(),
  /**
   * FB-7: when set, the host announces itself to Swttch as the holder of its session, writing
   * its registry entry into this directory (which must already exist) and serving Swttch's
   * control route on 127.0.0.1. The core decides at spawn only.
   */
  swttchHolder: z.object({ registryDir: z.string().min(1) }).optional(),
  /**
   * FB-62: folders the agent may read without a permission prompt (SDK `additionalDirectories`,
   * CLI `--add-dir`): the session's own uploads folder only, never the uploads root or the
   * state dir. Real paths. The host also reads inline images only from under these.
   */
  additionalDirectories: z.array(z.string().min(1)).max(8).optional(),
  /**
   * FB-82 X8, win32 only: the named pipe the host listens on (random per launch, made by the
   * core's launcher). POSIX hosts ignore it and use `<hostsDir>/<sessionId>.sock`; a win32
   * host without it exits 1. Not a secret: the host token is the handshake key.
   */
  endpoint: z.string().min(1).optional(),
  /**
   * FB-115: ask the SDK for prompt suggestions (option `promptSuggestions`), sent on as
   * `prompt_suggestion` frames. Cannot be switched off while the session runs.
   */
  promptSuggestions: z.boolean().optional(),
  /**
   * FB-119: the session accepts messages from other local Claude sessions (flag setting
   * `crossSessionInbound: "accept"`). Cannot be switched off while the session runs.
   */
  peerMessages: z.boolean().optional(),
});
export type HostSpec = z.infer<typeof HostSpec>;

export const HostState = z.enum(["starting", "working", "idle", "waiting"]);
export type HostState = z.infer<typeof HostState>;

/** One open `canUseTool` request. */
export const PermissionRequestFrame = z.object({
  t: z.literal("permission.request"),
  requestId: z.string(),
  toolUseId: z.string(),
  toolName: z.string(),
  agentId: z.string().nullable(),
  /** JSON of the input, cut to `HOST_PREVIEW_BYTES`. */
  inputPreview: z.string(),
  /** The full input: host and core memory only, never logged or stored. */
  input: z.record(z.string(), z.unknown()),
  suggestions: z.array(z.unknown()).nullable(),
  decisionReason: z.string().nullable(),
  at: Time,
});
export type PermissionRequestFrame = z.infer<typeof PermissionRequestFrame>;

export const LastTurn = z.object({
  startedAt: Time,
  endedAt: Time.nullable(),
  resultSubtype: z.string().nullable(),
});
export type LastTurn = z.infer<typeof LastTurn>;

// --- host to core -------------------------------------------------------------------------

/** Answer to `hello`; re-sent on every new connection. */
export const ReadyFrame = z.object({
  t: z.literal("ready"),
  v: z.number().int(),
  hostVersion: z.string(),
  sessionId: z.string(),
  pid: z.number().int(),
  claudePid: z.number().int().nullable(),
  projectRoot: z.string(),
  cwd: z.string(),
  origin: z.enum(["launch", "continue"]),
  startedAt: Time,
  state: HostState,
  waitingFor: z.string().nullable(),
  /** FB-110: the mode in effect as far as the host knows; an older host: the launch's. */
  permissionMode: z.string().nullable(),
  /** FB-110: the session was launched in `bypassPermissions`, so it may return to it. */
  bypassAllowed: z.boolean().optional(),
  model: z.string().nullable(),
  /** FB-72: the effort the host applies (the spec's, else the SDK's applied one); absent from an old host. */
  effort: EffortLevel.nullable().optional(),
  /** Every open permission request, so a new connection can show and answer them. */
  pending: z.array(PermissionRequestFrame),
  lastTurn: LastTurn.nullable(),
});
export type ReadyFrame = z.infer<typeof ReadyFrame>;

/**
 * FB-72: what the SDK applies now (`getSettings().applied`): sent after the SDK initialised, and
 * after every `set_model` / `set_effort`. `model` is the resolved id, `effort` the level or null
 * when the model has no effort setting.
 */
export const SettingsFrame = z.object({
  t: z.literal("settings"),
  model: z.string().nullable(),
  effort: EffortLevel.nullable(),
  /** FB-110: sent with a change of the permission mode (the agent's own name for it). */
  permissionMode: z.string().max(64).optional(),
  at: Time,
});
export type SettingsFrame = z.infer<typeof SettingsFrame>;

/** `working` on turn start, `idle` on result, `waiting` while a request is pending. */
export const StateFrame = z.object({
  t: z.literal("state"),
  state: HostState,
  waitingFor: z.string().nullable(),
  at: Time,
});
export type StateFrame = z.infer<typeof StateFrame>;

export const TurnFrame = z.object({
  t: z.literal("turn"),
  phase: z.enum(["started", "ended"]),
  at: Time,
  /** The SDK result subtype: `success`, `error_during_execution`, `error_max_turns`, … */
  resultSubtype: z.string().nullable(),
  isError: z.boolean().nullable(),
  numTurns: z.number().int().nullable(),
  /**
   * FB-95: the SDK's error code of the turn (`authentication_failed`, `billing_error`, …) when it
   * ended with `isError`; absent from an old host, null when the SDK named none.
   */
  errorKind: z.string().max(64).nullable().optional(),
});
export type TurnFrame = z.infer<typeof TurnFrame>;

export const PermissionClosedFrame = z.object({
  t: z.literal("permission.closed"),
  requestId: z.string(),
  reason: z.enum(["answered", "cancelled", "interrupted"]),
  by: z.enum(["core", "signal"]),
});
export type PermissionClosedFrame = z.infer<typeof PermissionClosedFrame>;

export const AckCode = z.enum([
  "ok",
  "not_accepting",
  "no_such_request",
  "already_closed",
  "bad_frame",
  "sdk_error",
]);
export type AckCode = z.infer<typeof AckCode>;

/** Answers every core command frame by its `id`. */
export const AckFrame = z.object({
  t: z.literal("ack"),
  id: z.string(),
  ok: z.boolean(),
  code: AckCode.nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});
export type AckFrame = z.infer<typeof AckFrame>;

export const ExitReason = z.enum([
  "agent_ended",
  "idle_stop",
  "stop_command",
  /** FB-7: Swttch's `release` (a take-over) ended the host at a turn boundary. */
  "released",
  "sdk_error",
  "claude_exit",
  "signal",
]);
export type ExitReason = z.infer<typeof ExitReason>;

/** Sent best effort right before the host exits. */
export const ExitingFrame = z.object({
  t: z.literal("exiting"),
  reason: ExitReason,
  code: z.number().int().nullable(),
  at: Time,
});
export type ExitingFrame = z.infer<typeof ExitingFrame>;

/** A refused connection (`unauthenticated`, `busy`, `version_unsupported`); the host closes it. */
export const HostErrorFrame = z.object({
  t: z.literal("error"),
  code: z.string(),
});
export type HostErrorFrame = z.infer<typeof HostErrorFrame>;

export const PingFrame = z.object({ t: z.literal("ping") });
export const PongFrame = z.object({ t: z.literal("pong") });

/** One SDK `SlashCommand` as the host read it (FB-24); the core derives the API item from it. */
export const HostSlashCommand = z.object({
  name: z.string().min(1).max(256),
  description: z.string().max(4096).default(""),
  argumentHint: z.string().max(512).optional(),
  /** The label the SDK appended to `description` (" (user)", " (project)", …). */
  descriptionEnding: z.string().max(128).optional(),
  builtin: z.boolean().optional(),
});
export type HostSlashCommand = z.infer<typeof HostSlashCommand>;

/**
 * FB-24 (additive to protocol v1; an older core drops it as a bad frame): the session's full
 * command list, sent after the SDK is initialized, on every `commands_changed` (the list
 * replaces the earlier one) and again after `ready` on every new connection. Memory only on
 * both sides; never logged (private skill names and descriptions).
 */
export const CommandsFrame = z.object({
  t: z.literal("commands"),
  commands: z.array(HostSlashCommand).max(2000),
  /** `terminal_slash_commands` of the init message, when seen; null before the first turn. */
  terminalOnly: z.array(z.string().max(256)).max(2000).nullable(),
  at: Time,
});
export type CommandsFrame = z.infer<typeof CommandsFrame>;

/**
 * The valid items of an SDK command list (`initializationResult().commands`, a
 * `commands_changed` message): anything that is not an object with a name is dropped, texts
 * are cut to the frame limits, at most 2000 items.
 */
export function parseSlashCommands(raw: unknown): HostSlashCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: HostSlashCommand[] = [];
  for (const item of raw) {
    if (out.length >= 2000) break;
    if (item === null || typeof item !== "object") continue;
    const source = item as Record<string, unknown>;
    if (typeof source.name !== "string" || source.name.length === 0) continue;
    const parsed = HostSlashCommand.safeParse({
      name: source.name.slice(0, 256),
      description: typeof source.description === "string" ? source.description.slice(0, 4096) : "",
      argumentHint:
        typeof source.argumentHint === "string" && source.argumentHint.length > 0
          ? source.argumentHint.slice(0, 512)
          : undefined,
      descriptionEnding:
        typeof source.descriptionEnding === "string"
          ? source.descriptionEnding.slice(0, 128)
          : undefined,
      builtin: source.builtin === true ? true : undefined,
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** The string items of `terminal_slash_commands`, or null when it is not a list. */
export function parseTerminalCommands(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map((item) => item.slice(0, 256))
    .slice(0, 2000);
}

/**
 * FB-49 P8 (additive to protocol v1, host 0.4.0): the plan windows the SDK reports with each
 * turn (`rate_limit_event`), already converted to the usage request's units: percent 0..100
 * and an ISO time. Carries no account data. A host that does not know it sends none.
 */
export const RateLimitWindow = z.object({
  type: z.string().min(1).max(64),
  utilization: z.number().min(0).max(100),
  resetsAt: Time.nullable(),
  status: z.string().max(32).nullable(),
});
export type RateLimitWindow = z.infer<typeof RateLimitWindow>;

export const RateLimitFrame = z.object({
  t: z.literal("rate_limit"),
  windows: z.array(RateLimitWindow).max(16),
  at: Time,
});
export type RateLimitFrame = z.infer<typeof RateLimitFrame>;

function rateLimitWindow(type: string, raw: unknown, fallback?: unknown): RateLimitWindow | null {
  if (raw === null || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const utilization = source.utilization;
  if (typeof utilization !== "number" || !Number.isFinite(utilization)) return null;
  const resets = source.resetsAt ?? fallback;
  let resetsAt: string | null = null;
  if (typeof resets === "number" && Number.isFinite(resets)) {
    const date = new Date(resets * 1000);
    if (!Number.isNaN(date.getTime())) resetsAt = date.toISOString();
  }
  const parsed = RateLimitWindow.safeParse({
    type: type.slice(0, 64),
    // The SDK event carries a fraction 0..1; the frame (like the usage request) a percent.
    utilization: Math.min(100, Math.max(0, Math.round(utilization * 1000) / 10)),
    resetsAt,
    status: typeof source.status === "string" ? source.status.slice(0, 32) : null,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The windows of an SDK `rate_limit_event`'s `rate_limit_info`: the entries of `unifiedWindows`,
 * else the top-level `rateLimitType`/`utilization`/`resetsAt`. Fractions become percent, epoch
 * seconds ISO times; malformed entries are dropped.
 */
export function parseRateLimitInfo(info: unknown): RateLimitWindow[] {
  if (info === null || typeof info !== "object") return [];
  const source = info as Record<string, unknown>;
  const out: RateLimitWindow[] = [];
  const unified = source.unifiedWindows;
  if (unified !== null && typeof unified === "object" && !Array.isArray(unified)) {
    for (const [type, raw] of Object.entries(unified as Record<string, unknown>)) {
      if (out.length >= 16) break;
      const window = rateLimitWindow(type, raw);
      if (window !== null) out.push(window);
    }
    if (out.length > 0) return out;
  }
  if (typeof source.rateLimitType === "string" && source.rateLimitType.length > 0) {
    const window = rateLimitWindow(source.rateLimitType, source, source.resetsAt);
    if (window !== null) out.push(window);
  }
  return out;
}

/**
 * FB-49 P11 (additive to protocol v1, host 0.5.0): the context-window fill of the session, from
 * the SDK's `getContextUsage({detail: "summary"})`. Only category ids and numbers: no category
 * name, file path, MCP tool, skill or agent name ever reaches the frame.
 */
export const ContextFrameCategory = z.object({
  id: z.string().min(1).max(64),
  tokens: z.number().int().min(0),
  kind: z.enum(["used", "free", "buffer"]),
});
export type ContextFrameCategory = z.infer<typeof ContextFrameCategory>;

export const ContextFrame = z.object({
  t: z.literal("context"),
  model: z.string().min(1).max(256).nullable(),
  usedTokens: z.number().int().min(0),
  limitTokens: z.number().int().min(1),
  categories: z.array(ContextFrameCategory).max(32),
  at: Time,
});
export type ContextFrame = z.infer<typeof ContextFrame>;

/** The category ids the SDK documents; any other id (or none) is counted under `other`. */
const KNOWN_CONTEXT_IDS: ReadonlySet<string> = new Set([
  "system_prompt",
  "system_tools",
  "mcp_tools",
  "mcp_instructions",
  "mcp_tools_deferred",
  "system_tools_deferred",
  "custom_agents",
  "memory_files",
  "skills",
  "messages",
  "autocompact_buffer",
  "compact_buffer",
  "free_space",
]);

function wholeTokens(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * The numbers of an SDK `getContextUsage()` answer, reduced to the frame's fields (without `t`
 * and `at`). Null when the totals are malformed. Rows of kind `deferred`, with 0 tokens, with
 * an unknown kind or malformed tokens are dropped; unknown or missing ids are summed per kind
 * under `other`. Names, paths and tool lists are never read.
 */
export function parseContextUsage(raw: unknown): Omit<ContextFrame, "t" | "at"> | null {
  if (raw === null || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const usedTokens = wholeTokens(source.totalTokens);
  const limit = wholeTokens(source.maxTokens);
  if (usedTokens === null || limit === null || limit <= 0) return null;
  const rows: ContextFrameCategory[] = [];
  const others = new Map<ContextFrameCategory["kind"], number>();
  if (Array.isArray(source.categories)) {
    for (const item of source.categories) {
      if (item === null || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const kind = row.kind;
      if (kind !== "used" && kind !== "free" && kind !== "buffer") continue;
      const tokens = wholeTokens(row.tokens);
      if (tokens === null || tokens === 0) continue;
      if (typeof row.id === "string" && KNOWN_CONTEXT_IDS.has(row.id)) {
        rows.push({ id: row.id, tokens, kind });
      } else {
        others.set(kind, (others.get(kind) ?? 0) + tokens);
      }
    }
  }
  for (const [kind, tokens] of others) rows.push({ id: "other", tokens, kind });
  const model =
    typeof source.model === "string" && source.model.length > 0 ? source.model.slice(0, 256) : null;
  return { model, usedTokens, limitTokens: limit, categories: rows.slice(0, 32) };
}

/** A background task id as the SDK gives it (the same id the hooks carry). */
const BackgroundTaskId = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9_:.-]+$/);

/**
 * FB-80 (additive to protocol v1, host 0.7.0; an older core drops it as a bad frame): the
 * session's background tasks as the SDK stream tells them (`background_tasks_changed`,
 * `task_started`, `task_updated`, `task_notification`). Ids and the SDK's `task_type` only: no
 * description, command or output. Sent on every change and again after `ready` on every new
 * connection. An older host sends none.
 */
export const BackgroundTasksFrame = z.object({
  t: z.literal("background_tasks"),
  /** The tasks that run now. `passive`: ambient, or launched by a subagent. */
  tasks: z
    .array(
      z.object({
        id: BackgroundTaskId,
        type: z.string().max(32),
        passive: z.boolean().optional(),
      }),
    )
    .max(100),
  /**
   * The latest ids of this process that ended, so that an end read while no core listened is not
   * lost. A task the stream never named is in neither list: nothing is said about it.
   */
  ended: z.array(BackgroundTaskId).max(128),
  at: Time,
});
export type BackgroundTasksFrame = z.infer<typeof BackgroundTasksFrame>;

/**
 * FB-115 (additive to protocol v1, host 0.8.0; an older core ignores it): the user's next message
 * as the SDK proposes it, after a turn ended. Sent only while the session is idle with no message
 * waiting, and again after `ready` on a new connection until a message or a turn drops it. Only a
 * host whose spec says `promptSuggestions` sends it. Text of the conversation: never logged.
 */
export const PromptSuggestionFrame = z.object({
  t: z.literal("prompt_suggestion"),
  /** Trimmed, 1..`SESSION_SUGGESTION_MAX` characters. */
  text: SessionSuggestion.shape.text,
  at: Time,
});
export type PromptSuggestionFrame = z.infer<typeof PromptSuggestionFrame>;

export const HostToCoreFrame = z.discriminatedUnion("t", [
  BackgroundTasksFrame,
  ReadyFrame,
  StateFrame,
  CommandsFrame,
  SettingsFrame,
  RateLimitFrame,
  ContextFrame,
  PromptSuggestionFrame,
  TurnFrame,
  PermissionRequestFrame,
  PermissionClosedFrame,
  AckFrame,
  ExitingFrame,
  HostErrorFrame,
  PingFrame,
  PongFrame,
]);
export type HostToCoreFrame = z.infer<typeof HostToCoreFrame>;

// --- core to host -------------------------------------------------------------------------

/** The first core frame; `token` is the content of `host.token`. */
export const HelloFrame = z.object({
  t: z.literal("hello"),
  v: z.number().int(),
  token: z.string(),
  coreEpoch: z.string(),
});
export type HelloFrame = z.infer<typeof HelloFrame>;

/** Pushed into the SDK input as one user message with a fresh uuid (`ack.detail.uuid`). */
export const MessageFrame = z.object({
  t: z.literal("message"),
  id: z.string(),
  text: z.string().min(1),
  msgId: z.string(),
  /**
   * FB-62: image files the host reads itself and sends to the model as image blocks after the
   * text (bytes never cross this socket). `mediaType` is advisory: the host sniffs the magic
   * bytes and sends the sniffed type; a file that is not a PNG, JPEG, GIF or WebP, is over
   * `HOST_IMAGE_MAX_BYTES` or lies outside the host's `additionalDirectories` is left out (the
   * text names its path anyway).
   */
  images: z
    .array(z.object({ path: z.string().min(1), mediaType: z.string().min(1).max(100) }))
    .max(10)
    .optional(),
});
export type MessageFrame = z.infer<typeof MessageFrame>;

/** `Query.interrupt()`; open permission requests close with reason `interrupted`. */
export const InterruptFrame = z.object({
  t: z.literal("interrupt"),
  id: z.string(),
});
export type InterruptFrame = z.infer<typeof InterruptFrame>;

/** Answers one open request (E03 uses it; E02 builds and tests it). */
export const PermissionAnswerFrame = z.object({
  t: z.literal("permission.answer"),
  id: z.string(),
  requestId: z.string(),
  behavior: z.enum(["allow", "deny"]),
  updatedInput: z.record(z.string(), z.unknown()).nullable().optional(),
  /** Session-scope suggestions only, passed to `canUseTool` unchanged. */
  updatedPermissions: z.array(z.unknown()).nullable().optional(),
  message: z.string().nullable().optional(),
  interrupt: z.boolean().default(false),
});
export type PermissionAnswerFrame = z.infer<typeof PermissionAnswerFrame>;

/**
 * `Query.setPermissionMode`, valid idle and mid-turn, no turn. The ack's `detail.permissionMode`
 * is the mode in effect. `bypassPermissions` acks `bad_frame` unless the session was launched in
 * it; a mode the CLI refuses acks `bad_frame`.
 */
export const SetPermissionModeFrame = z.object({
  t: z.literal("set_permission_mode"),
  id: z.string(),
  mode: PermissionMode,
});
export type SetPermissionModeFrame = z.infer<typeof SetPermissionModeFrame>;

/**
 * FB-62: widens a running host's readable folders (SDK `applyFlagSettings` with
 * `permissions.additionalDirectories`), so a session started before uploads existed, or taken
 * over, needs no permission card to read its uploads folder. Idempotent.
 */
export const SetAdditionalDirectoriesFrame = z.object({
  t: z.literal("set_additional_directories"),
  id: z.string(),
  directories: z.array(z.string().min(1)).min(1).max(8),
});
export type SetAdditionalDirectoriesFrame = z.infer<typeof SetAdditionalDirectoriesFrame>;

/**
 * FB-72: `Query.setModel(model)`, valid idle and mid-turn, no turn. `model` is always an
 * explicit alias or id (`setModel(undefined)` would fall to the account default, not to the
 * session's launch value). A rejected value acks `bad_frame`. The ack's `detail` carries the
 * applied `{ model, effort }`.
 */
export const SetModelFrame = z.object({
  t: z.literal("set_model"),
  id: z.string(),
  model: z.string().min(1).max(100),
});
export type SetModelFrame = z.infer<typeof SetModelFrame>;

/**
 * FB-72: `applyFlagSettings({ effortLevel })`, valid idle and mid-turn, no turn. `level` is
 * always explicit (`null` would clear the flag to the model's default, which the core never
 * asks for). The effort does not survive a resume: the core re-sends it after every host start.
 * The ack's `detail` carries the applied `{ model, effort }`.
 */
export const SetEffortFrame = z.object({
  t: z.literal("set_effort"),
  id: z.string(),
  level: EffortLevel,
});
export type SetEffortFrame = z.infer<typeof SetEffortFrame>;

/** Ends the input stream; the host exits after the SDK closes (≤10 s, then SIGTERM its CLI). */
export const StopFrame = z.object({
  t: z.literal("stop"),
  id: z.string(),
  interrupt: z.boolean().default(false),
});
export type StopFrame = z.infer<typeof StopFrame>;

export const CoreToHostFrame = z.discriminatedUnion("t", [
  HelloFrame,
  MessageFrame,
  InterruptFrame,
  PermissionAnswerFrame,
  SetPermissionModeFrame,
  SetAdditionalDirectoriesFrame,
  SetModelFrame,
  SetEffortFrame,
  StopFrame,
  PingFrame,
  PongFrame,
]);
export type CoreToHostFrame = z.infer<typeof CoreToHostFrame>;

/** Core command frames: each carries an `id` and is answered by one `ack`. */
export type HostCommandFrame =
  | MessageFrame
  | InterruptFrame
  | PermissionAnswerFrame
  | SetPermissionModeFrame
  | SetAdditionalDirectoriesFrame
  | SetModelFrame
  | SetEffortFrame
  | StopFrame;

/**
 * Splits a byte stream into NDJSON lines. `onLine` gets each complete line (without the
 * newline); a line longer than `maxBytes` is dropped and reported through `onOversize`, and
 * the rest of it up to the next newline is skipped.
 */
export class LineSplitter {
  private chunks: Buffer[] = [];
  private size = 0;
  private skipping = false;
  private readonly maxBytes: number;
  private readonly onLine: (line: string) => void;
  private readonly onOversize: () => void;

  constructor(
    onLine: (line: string) => void,
    onOversize: () => void,
    maxBytes = HOST_MAX_LINE_BYTES,
  ) {
    this.onLine = onLine;
    this.onOversize = onOversize;
    this.maxBytes = maxBytes;
  }

  push(data: Buffer): void {
    let start = 0;
    for (;;) {
      const newline = data.indexOf(10, start);
      const end = newline === -1 ? data.length : newline;
      if (!this.skipping) {
        const piece = data.subarray(start, end);
        if (this.size + piece.length > this.maxBytes) {
          this.chunks = [];
          this.size = 0;
          this.skipping = true;
          this.onOversize();
        } else if (piece.length > 0) {
          this.chunks.push(Buffer.from(piece));
          this.size += piece.length;
        }
      }
      if (newline === -1) return;
      if (!this.skipping) {
        const line = Buffer.concat(this.chunks).toString("utf8");
        this.chunks = [];
        this.size = 0;
        if (line.trim().length > 0) this.onLine(line);
      }
      this.skipping = false;
      start = newline + 1;
    }
  }
}

/** One frame as an NDJSON line. */
export function encodeFrame(frame: HostToCoreFrame | CoreToHostFrame): string {
  return `${JSON.stringify(frame)}\n`;
}

/** JSON of `value` cut to `maxBytes` UTF-8 bytes (on a character boundary). */
export function previewJson(value: unknown, maxBytes = HOST_PREVIEW_BYTES): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    text = "[unserializable]";
  }
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let cut = text.slice(0, maxBytes);
  while (Buffer.byteLength(cut, "utf8") > maxBytes) cut = cut.slice(0, -1);
  return cut;
}
