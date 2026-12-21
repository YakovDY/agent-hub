/**
 * The ingress whitelist (AD-18, AD-27). Only `HookMeta` leaves the request handler: every
 * other field of a hook payload (`prompt`, `tool_input`, `tool_response`, `message`,
 * `last_assistant_message`, paths, …) is dropped here and never reaches the domain, a log, the
 * store or an event. Values are kept only when they are strings of bounded length.
 */
import { createHash } from "node:crypto";
import type { ShareFields } from "@agent-hub/contract";

/** The events (E01, E04) of `packages/hook-shim/events.json`; a core test keeps the two equal. */
export const HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionDenied",
  "PermissionRequest",
  "Notification",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
] as const;

export type HookEventName = (typeof HOOK_EVENTS)[number];

const EVENT_SET: ReadonlySet<string> = new Set(HOOK_EVENTS);

export function isHookEvent(name: string): name is HookEventName {
  return EVENT_SET.has(name);
}

/** Whitelisted fields and the longest value kept for each (longer values are dropped). */
export const HOOK_META_LIMITS = {
  hook_event_name: 64,
  session_id: 128,
  cwd: 4096,
  agent_id: 128,
  agent_type: 128,
  prompt_id: 128,
  tool_name: 256,
  tool_use_id: 128,
  notification_type: 64,
  source: 64,
  reason: 64,
  session_title: 1024,
  permission_mode: 64,
  // E02 (AD-38): the conversation hub watches the transcript file. Kept in its memory only.
  transcript_path: 4096,
  agent_transcript_path: 4096,
  // FB-95: the error code of a `StopFailure` only (see `ERROR_CODE`); other events' `error` is text.
  error: 64,
} as const;

const ERROR_CODE = /^[a-z_]+$/;

export type HookMetaField = keyof typeof HOOK_META_LIMITS;

export const HOOK_META_FIELDS = Object.keys(HOOK_META_LIMITS) as HookMetaField[];

export type HookMeta = { hook_event_name: string; session_id: string } & Partial<
  Record<Exclude<HookMetaField, "hook_event_name" | "session_id">, string>
>;

/**
 * The whitelisted fields of a parsed payload object. Null when `hook_event_name` or a non-empty
 * `session_id` is missing (the ingress answers 400).
 */
export function parseHookMeta(body: Record<string, unknown>): HookMeta | null {
  const kept: Partial<Record<HookMetaField, string>> = {};
  for (const field of HOOK_META_FIELDS) {
    const value = body[field];
    if (typeof value !== "string" || value.length > HOOK_META_LIMITS[field]) continue;
    if (field === "error" && (body.hook_event_name !== "StopFailure" || !ERROR_CODE.test(value))) {
      continue;
    }
    kept[field] = value;
  }
  const { hook_event_name, session_id } = kept;
  if (hook_event_name === undefined || session_id === undefined || session_id.length === 0) {
    return null;
  }
  return { ...kept, hook_event_name, session_id };
}

/** The hub's share tool (AD-45): the one tool whose input the ingress keeps parts of. */
export const SHARE_TOOL_NAME = "mcp__agent-hub__share_artifact";

/** Longest `tool_input` value kept for the share tool (longer values drop the share). */
export const SHARE_FIELD_LIMITS = { path: 4096, title: 200, note: 2000 } as const;

export type { ShareFields };

/**
 * The share fields of a payload: only for `PostToolUse` of `SHARE_TOOL_NAME`, with a
 * `tool_use_id`, a non-empty string `tool_input.path` and `tool_input.title` within limits, and
 * `tool_input.note` absent or a string within its limit; else null. Every other tool's input and
 * every `tool_response` stay out (C9).
 */
export function shareFieldsOf(body: Record<string, unknown>): ShareFields | null {
  if (body.hook_event_name !== "PostToolUse" || body.tool_name !== SHARE_TOOL_NAME) return null;
  const toolUseId = body.tool_use_id;
  if (
    typeof toolUseId !== "string" ||
    toolUseId.length === 0 ||
    toolUseId.length > HOOK_META_LIMITS.tool_use_id
  ) {
    return null;
  }
  const input = body.tool_input;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const { path, title, note } = input as Record<string, unknown>;
  if (typeof path !== "string" || path.length === 0 || path.length > SHARE_FIELD_LIMITS.path) {
    return null;
  }
  if (typeof title !== "string" || title.length === 0 || title.length > SHARE_FIELD_LIMITS.title) {
    return null;
  }
  if (note !== undefined && note !== null) {
    if (typeof note !== "string" || note.length > SHARE_FIELD_LIMITS.note) return null;
  }
  return { toolUseId, path, title, note: typeof note === "string" ? note : null };
}

/** One `background_tasks` entry of a `Stop`/`SubagentStop` (AD-70): id and status, no description. */
export interface BackgroundTaskRef {
  id: string;
  status: string;
}

/** What the E04 extractors keep of a payload (AD-70); every key is optional. */
export interface SubagentFields {
  /** `PreToolUse` of `Agent`/`Task`: `tool_input.run_in_background`; null when absent. */
  runInBackground?: boolean | null;
  /** `Stop`/`SubagentStop`: the subagent entries of `background_tasks`; null when absent. */
  backgroundTasks?: BackgroundTaskRef[] | null;
  /** `PostToolUseFailure`: the payload's `is_interrupt`. */
  isInterrupt?: boolean;
}

export const AGENT_TOOL_NAMES: ReadonlySet<string> = new Set(["Agent", "Task"]);

/**
 * `PreToolUse` of the `Agent`/`Task` tool: `{runInBackground}` from `tool_input.run_in_background`
 * (a boolean, else null); nothing else of the input (AD-18). Null for every other hook.
 */
export function agentCallOf(
  body: Record<string, unknown>,
): { runInBackground: boolean | null } | null {
  if (body.hook_event_name !== "PreToolUse") return null;
  const tool = body.tool_name;
  if (typeof tool !== "string" || !AGENT_TOOL_NAMES.has(tool)) return null;
  const input = body.tool_input;
  const flag =
    input !== null && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>).run_in_background
      : undefined;
  return { runInBackground: typeof flag === "boolean" ? flag : null };
}

/** Most `background_tasks` entries kept. */
export const BACKGROUND_TASKS_MAX = 100;

/**
 * `Stop`/`SubagentStop`: `[{id, status}]` of the `background_tasks` entries with `type`
 * `subagent` (description dropped, AD-18); null when the field is absent or not an array.
 * Null for every other hook.
 */
export function backgroundTasksOf(body: Record<string, unknown>): BackgroundTaskRef[] | null {
  if (body.hook_event_name !== "Stop" && body.hook_event_name !== "SubagentStop") return null;
  const list = body.background_tasks;
  if (!Array.isArray(list)) return null;
  const out: BackgroundTaskRef[] = [];
  for (const entry of list) {
    if (out.length >= BACKGROUND_TASKS_MAX) break;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { id, type, status } = entry as Record<string, unknown>;
    if (type !== "subagent" || typeof id !== "string" || id.length === 0) continue;
    if (id.length > HOOK_META_LIMITS.agent_id) continue;
    out.push({ id, status: typeof status === "string" ? status.slice(0, 64) : "" });
  }
  return out;
}

/** `PostToolUseFailure`: whether the payload says `is_interrupt: true`; null for other hooks. */
export function isInterruptOf(body: Record<string, unknown>): boolean | null {
  if (body.hook_event_name !== "PostToolUseFailure") return null;
  return body.is_interrupt === true;
}

/** The E04 extractors' results for one payload, or null when none applies. */
export function subagentFieldsOf(body: Record<string, unknown>): SubagentFields | null {
  const out: SubagentFields = {};
  const call = agentCallOf(body);
  if (call) out.runInBackground = call.runInBackground;
  if (body.hook_event_name === "Stop" || body.hook_event_name === "SubagentStop") {
    out.backgroundTasks = backgroundTasksOf(body);
  }
  const interrupt = isInterruptOf(body);
  if (interrupt !== null) out.isInterrupt = interrupt;
  return Object.keys(out).length === 0 ? null : out;
}

/** FB-54: bounds of the derived background-task fields. */
export const BACKGROUND_LIMITS = { id: 128, description: 200, items: 32 } as const;

const BACKGROUND_ID = /^[A-Za-z0-9_:.-]+$/;

/** One background item the ingress keeps: an id, a kind and a cut description; never a command. */
export interface BackgroundItem {
  id: string;
  /** `shell`, `monitor` (Claude's `type`, any other bounded string kept) or `wakeup`. */
  type: string;
  description: string;
  /** `wakeup` entries of `session_crons`: whether the cron repeats. */
  recurring?: boolean;
  /** Epoch ms of a scheduled wake (`ScheduleWakeup`, `CronCreate` results). */
  wakeAt?: number;
  /**
   * FB-80: a non-persistent `Monitor`'s timeout in ms (`tool_response.timeoutMs`, else
   * `tool_input.timeout_ms`, else the tool's default); absent for a persistent monitor.
   */
  timeoutMs?: number;
}

/** FB-80: the Monitor tool's default timeout when neither the response nor the input names one. */
export const MONITOR_DEFAULT_TIMEOUT_MS = 300_000;

function monitorTimeoutOf(
  input: Record<string, unknown> | null,
  response: Record<string, unknown>,
): number | undefined {
  if (response.persistent === true || input?.persistent === true) return undefined;
  return epochMs(response.timeoutMs) ?? epochMs(input?.timeout_ms) ?? MONITOR_DEFAULT_TIMEOUT_MS;
}

/**
 * FB-54: what the ingress derives for the per-session background set (memory only). Whitelisted
 * and bounded; the payload's `command`, `prompt` text, output paths and `tool_input` never leave
 * the handler through it.
 */
export interface BackgroundFields {
  /** `Stop`/`StopFailure`: the authoritative list (tasks and crons); replaces the set. */
  snapshot?: BackgroundItem[];
  /** `PostToolUse`: an item the tool call started. */
  started?: BackgroundItem;
  /** `PostToolUse` of `TaskStop`: the id it stopped. */
  stopped?: string;
  /** `UserPromptSubmit` of a `<task-notification>` with a final `<status>`: the ended task's id. */
  ended?: string;
  /** `UserPromptSubmit` whose prompt is a task notification (with or without a status). */
  notification?: boolean;
}

function boundedId(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (value.length > BACKGROUND_LIMITS.id || !BACKGROUND_ID.test(value)) return null;
  return value;
}

function cut(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function epochMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

const NOTIFICATION_HEAD = /^\s*<task-notification>/;
const NOTIFICATION_TASK_ID = /<task-id>([^<\s]{1,128})<\/task-id>/;
const NOTIFICATION_STATUS = /<status>(completed|failed|killed)<\/status>/;

/**
 * FB-54: the derived background fields of one payload, or null when none applies. See
 * `BackgroundFields` for what each hook yields.
 */
export function backgroundFieldsOf(body: Record<string, unknown>): BackgroundFields | null {
  const event = body.hook_event_name;
  const out: BackgroundFields = {};
  if (event === "Stop" || event === "StopFailure") {
    const items: BackgroundItem[] = [];
    const tasks = Array.isArray(body.background_tasks) ? body.background_tasks : [];
    for (const entry of tasks) {
      if (items.length >= BACKGROUND_LIMITS.items) break;
      const e = asRecord(entry);
      const id = e ? boundedId(e.id) : null;
      if (!e || id === null || e.type === "subagent") continue;
      items.push({
        id,
        type: typeof e.type === "string" && e.type.length <= 32 ? e.type : "shell",
        description: cut(e.description, BACKGROUND_LIMITS.description),
      });
    }
    const crons = Array.isArray(body.session_crons) ? body.session_crons : [];
    for (const entry of crons) {
      if (items.length >= BACKGROUND_LIMITS.items) break;
      const e = asRecord(entry);
      const id = e ? boundedId(e.id) : null;
      if (!e || id === null) continue;
      items.push({
        id,
        type: "wakeup",
        description: cut(e.prompt, 120),
        recurring: e.recurring === true,
      });
    }
    if (Array.isArray(body.background_tasks) || Array.isArray(body.session_crons)) {
      out.snapshot = items;
    }
  } else if (event === "PostToolUse") {
    const input = asRecord(body.tool_input);
    const response = asRecord(body.tool_response);
    const tool = body.tool_name;
    if (tool === "Bash" && response) {
      const id = boundedId(response.backgroundTaskId);
      if (id !== null) {
        out.started = {
          id,
          type: "shell",
          description: cut(input?.description, BACKGROUND_LIMITS.description),
        };
      }
    } else if (tool === "Monitor" && response) {
      const id = boundedId(response.taskId);
      if (id !== null) {
        const timeoutMs = monitorTimeoutOf(input, response);
        out.started = {
          id,
          type: "monitor",
          description: cut(input?.description, BACKGROUND_LIMITS.description),
          ...(timeoutMs !== undefined && { timeoutMs }),
        };
      }
    } else if (tool === "ScheduleWakeup" && response) {
      const at = epochMs(response.scheduledFor);
      const toolUse = boundedId(body.tool_use_id);
      const own = boundedId(response.id);
      const id = own ?? (toolUse === null ? null : `wake:${toolUse}`);
      if (id !== null && id.length <= BACKGROUND_LIMITS.id) {
        out.started = {
          id,
          type: "wakeup",
          description: cut(input?.reason ?? input?.prompt, 120),
          ...(at !== undefined && { wakeAt: at }),
        };
      }
    } else if (tool === "CronCreate" && response) {
      const id = boundedId(response.id);
      const at = epochMs(response.nextFireAt);
      if (id !== null) {
        out.started = {
          id,
          type: "wakeup",
          description: cut(input?.prompt, 120),
          recurring: response.recurring === true,
          ...(at !== undefined && { wakeAt: at }),
        };
      }
    } else if (tool === "TaskStop") {
      const id = boundedId(response?.task_id) ?? boundedId(input?.task_id);
      if (id !== null) out.stopped = id;
    }
  } else if (event === "UserPromptSubmit" && typeof body.prompt === "string") {
    if (NOTIFICATION_HEAD.test(body.prompt.slice(0, 64))) {
      out.notification = true;
      // The final status sits after the task id and the output path: scan the head only.
      // Event and summary text is free text: drop it before looking for the status.
      const head = body.prompt
        .slice(0, 4096)
        .replace(/<event>[\s\S]*?<\/event>/g, "")
        .replace(/<summary>[\s\S]*?<\/summary>/g, "");
      const id = NOTIFICATION_TASK_ID.exec(head)?.[1];
      if (id !== undefined && NOTIFICATION_STATUS.test(head) && boundedId(id) !== null) {
        out.ended = id;
      }
    }
  }
  return Object.keys(out).length === 0 ? null : out;
}

/** Census bounds: longer names and names beyond the count are ignored. */
export const CENSUS_NAME_MAX = 64;
export const CENSUS_FIELDS_MAX = 100;

/** Top-level field names of a payload (names only, for the census), bounded. */
export function fieldNamesOf(body: Record<string, unknown>): string[] {
  const names: string[] = [];
  for (const name of Object.keys(body)) {
    if (name.length === 0 || name.length > CENSUS_NAME_MAX) continue;
    names.push(name);
    if (names.length >= CENSUS_FIELDS_MAX) break;
  }
  return names;
}

/** Canonical JSON: object keys sorted at every depth, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    if (record[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * AD-50: hex SHA-256 of the canonical JSON of a `tool_input` object, the key that matches a
 * `PermissionRequest` to its `PreToolUse`. Null when `tool_input` is not an object. The input
 * itself never leaves the ingress handler through this (AD-18).
 */
export function toolInputSha256Of(body: Record<string, unknown>): string | null {
  const input = body.tool_input;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  return createHash("sha256").update(canonicalJson(input), "utf8").digest("hex");
}

export const REDACTED = "<redacted>";

/** Whitelisted fields record mode still redacts: local paths of transcripts (fixtures, C15). */
export const RECORD_REDACTED_FIELDS: ReadonlySet<string> = new Set([
  "transcript_path",
  "agent_transcript_path",
]);

/** A record-mode payload value: a kept string, or the share tool's kept `tool_input`. */
export type RecordedValue = string | Record<string, string>;

/**
 * Dev record mode: the payload's top-level keys with whitelisted values kept and every other
 * value (and the `RECORD_REDACTED_FIELDS`) replaced by `"<redacted>"`. For the share tool's
 * `PostToolUse` only, `tool_input` keeps the share fields (`path`, `title`, `note`) the ingress
 * keeps; its `tool_response` stays redacted.
 */
export function redactPayload(
  body: Record<string, unknown>,
  meta: HookMeta,
  share: ShareFields | null = shareFieldsOf(body),
): Record<string, RecordedValue> {
  const out: Record<string, RecordedValue> = {};
  const kept = meta as Record<string, string | undefined>;
  for (const name of fieldNamesOf(body)) {
    if (name === "tool_input" && share) {
      out[name] =
        share.note === null
          ? { path: share.path, title: share.title }
          : { path: share.path, title: share.title, note: share.note };
      continue;
    }
    const value = kept[name];
    const keep =
      value !== undefined && name in HOOK_META_LIMITS && !RECORD_REDACTED_FIELDS.has(name);
    out[name] = keep ? value : REDACTED;
  }
  return out;
}
