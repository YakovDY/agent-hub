/**
 * The ingress whitelist (AD-18, AD-27). Only `HookMeta` leaves the request handler: every
 * other field of a hook payload (`prompt`, `tool_input`, `tool_response`, `message`,
 * `last_assistant_message`, paths, …) is dropped here and never reaches the domain, a log, the
 * store or an event. Values are kept only when they are strings of bounded length.
 */

/** The E01 events of `packages/hook-shim/events.json`; a core test keeps the two equal. */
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
} as const;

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
    kept[field] = value;
  }
  const { hook_event_name, session_id } = kept;
  if (hook_event_name === undefined || session_id === undefined || session_id.length === 0) {
    return null;
  }
  return { ...kept, hook_event_name, session_id };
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

export const REDACTED = "<redacted>";

/** Whitelisted fields record mode still redacts: local paths of transcripts (fixtures, C15). */
export const RECORD_REDACTED_FIELDS: ReadonlySet<string> = new Set([
  "transcript_path",
  "agent_transcript_path",
]);

/**
 * Dev record mode: the payload's top-level keys with whitelisted values kept and every other
 * value (and the `RECORD_REDACTED_FIELDS`) replaced by `"<redacted>"`.
 */
export function redactPayload(
  body: Record<string, unknown>,
  meta: HookMeta,
): Record<string, string> {
  const out: Record<string, string> = {};
  const kept = meta as Record<string, string | undefined>;
  for (const name of fieldNamesOf(body)) {
    const value = kept[name];
    const keep =
      value !== undefined && name in HOOK_META_LIMITS && !RECORD_REDACTED_FIELDS.has(name);
    out[name] = keep ? value : REDACTED;
  }
  return out;
}
