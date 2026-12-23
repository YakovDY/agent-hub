/**
 * Claude's doctor checks (story 1.11, AD-35; moved here by FB-49 P10) as pure functions over
 * values already gathered from live sources (`sources.ts`) or a fixture dir (`fixture.ts`). The
 * baseline is
 * `supported-versions.json`, the contract's `AgentRow`, `events.json` `requiredFields` and the
 * Swttch actions E02–E04 need.
 */
import { isDeepStrictEqual } from "node:util";
import {
  AGENT_ROW_KNOWN_KEYS,
  AGENT_ROW_KNOWN_VALUES,
  AGENT_ROW_REQUIRED_KEYS,
  AgentRow,
} from "@agent-hub/contract";
import { compareVersions } from "@agent-hub/platform/release-manifest";
import { HOST_PROTOCOL_VERSION } from "@agent-hub/session-host/protocol";
import { flatItems, mapMessages } from "../transcript/conversation.ts";
import { type Check, checkFrom } from "./check.ts";
import { type HookForm, POSIX_FORM } from "./hook-form.ts";
import type { McpState } from "./mcp.ts";
import { buildBlock, type EventEntry, isAgentHubGroup, isJsonObject } from "./settings-block.ts";

/** What is known of one tool's versions: a floor, the newest one the hub was tested with, and bad ones. */
export interface VersionRange {
  minimum: string;
  testedUpTo: string;
  knownBad: string[];
}

export interface SupportedVersions {
  claude: VersionRange;
  swttch: VersionRange;
  /** The Agent SDK versions the hub's conversation mapping was recorded against. */
  sdk: VersionRange;
}

type VersionVerdict = "unusable" | "tested" | "newer";

/** Where `version` stands against `range`; null when it is not a comparable version. */
function verdictOf(version: string, range: VersionRange): VersionVerdict | null {
  try {
    if (range.knownBad.includes(version) || compareVersions(version, range.minimum) < 0) {
      return "unusable";
    }
    return compareVersions(version, range.testedUpTo) > 0 ? "newer" : "tested";
  } catch {
    return null;
  }
}

/** One `events.json` entry as doctor reads it. */
export interface EventFields {
  event: string;
  requiredFields: string[];
  /** The epic that added the event (`E01`, `E04`, ...); named in drift findings of later epics. */
  epic?: string;
}

/** Key sets and `kind`/`status` values of `agents --json` rows (names and enum values only). */
export interface RowCensus {
  keySets: string[][];
  values: { kind: string[]; status: string[] };
  /** Names of present fields whose value fails `AgentRow` (e.g. a type change); names only. */
  invalidFields?: string[];
}

/** The rows of one `agents --json` read, or why there are none to check. */
export type AgentsRead = { ok: true; census: RowCensus } | { ok: false; problem: string };

/** One backend's `capabilities`: action names and version (null when it reports none). */
export interface Backend {
  actions: string[];
  version: string | null;
}

export interface SwttchInput {
  /** `health.swttch` from the census; null in fixture mode. */
  health: string | null;
  backends: Backend[];
}

export interface HistoryInput {
  status: "ok" | "no_project" | "empty" | "failing";
  keys: string[];
}

/**
 * The actions E02–E04 call on a Swttch backend, with the epic that needs each (AD-35). A
 * backend without an E02 action fails (steering through the plugin is broken); E03 and E04
 * actions warn until those epics ship.
 */
export const SWTTCH_ACTIONS: ReadonlyArray<readonly [string, string]> = [
  ["send_message", "E02"],
  ["interrupt", "E02"],
  ["answer_tool", "E03"],
  ["activity", "E04"],
];

/** A hook field is stale when it was last seen longer ago than this (census times, 7 days). */
export const HOOK_FIELD_STALE_MS = 7 * 24 * 3_600_000;

/** Check titles by id (the install ones are in `INSTALL_CHECKS`). */
export const TITLES = {
  versions: "Claude Code and Swttch versions",
  core: "Core census over admin.sock",
  "agents.live": "claude agents --json rows against AgentRow",
  "agents.fixture": "Recorded agents --json rows against AgentRow",
  "agents.census": "Last polled row keys against AgentRow",
  "hooks.fields": "Hook fields against events.json requiredFields",
  "swttch.capabilities": "Swttch capabilities",
  "history.sdk": "SDK listSessions keys",
  "subagents.trace": "Subagent meta.json keys",
  "permission.prompt": "can_use_tool request keys",
  "sdk.version": "Installed Agent SDK version",
  "conversation.sdk": "SDK conversation message shapes",
  "conversation.census": "Conversation items the core could not map",
  "host.protocol": "Session host protocol version",
} as const;

/** Keys doctor needs on a `listSessions` item. */
export const HISTORY_KEYS = ["sessionId", "summary", "lastModified"] as const;

const NAME_MAX = 64;
const VALUE_MAX = 32;
const SETS_MAX = 32;
const KEYS_MAX = 64;

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** A value safe to print: at most 32 printable characters, else `(unprintable)`. */
export function censusValue(value: string): string {
  const cut = value.slice(0, VALUE_MAX);
  return /^[\x20-\x7e]+$/.test(cut) ? cut : "(unprintable)";
}

/**
 * Key sets (distinct, sorted, ≤32 sets of ≤64 names of 1–64 characters), the string `kind`
 * and `status` values, and the names of fields whose values fail `AgentRow`, of the object
 * items of `items`. No other value leaves this function.
 */
export function rowCensusOf(items: readonly unknown[]): RowCensus {
  const seen = new Set<string>();
  const keySets: string[][] = [];
  const kind = new Set<string>();
  const status = new Set<string>();
  const invalid = new Set<string>();
  for (const item of items) {
    if (!isJsonObject(item)) continue;
    const parsed = AgentRow.safeParse(item);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === "string" && field in item && field.length <= NAME_MAX) {
          invalid.add(field);
        }
      }
    }
    if (typeof item.kind === "string" && kind.size < SETS_MAX) kind.add(censusValue(item.kind));
    if (typeof item.status === "string" && status.size < SETS_MAX) {
      status.add(censusValue(item.status));
    }
    if (keySets.length >= SETS_MAX) continue;
    const keys = Object.keys(item)
      .filter((key) => key.length > 0 && key.length <= NAME_MAX)
      .sort()
      .slice(0, KEYS_MAX);
    const id = JSON.stringify(keys);
    if (seen.has(id)) continue;
    seen.add(id);
    keySets.push(keys);
  }
  return {
    keySets,
    values: { kind: [...kind], status: [...status] },
    invalidFields: [...invalid].sort(),
  };
}

/** `2.1.333 (Claude Code)` → `2.1.333`; null when it does not start with a version. */
export function parseVersion(output: string): string | null {
  const match = /^\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,20})?)/.exec(output);
  return match?.[1] ?? null;
}

export function versionsCheck(
  /** `swttch: undefined` leaves Swttch out (an OS without it). */
  found: { claude: string | null; swttch?: string | null | undefined },
  supported: SupportedVersions,
): Check {
  const fails: string[] = [];
  const warns: string[] = [];
  const passes: string[] = [];
  const one = (name: string, version: string | null, range: VersionRange, fatal: boolean) => {
    const verdict = version === null ? null : verdictOf(version, range);
    if (version === null) warns.push(`${name} version unknown`);
    else if (verdict === null)
      warns.push(`${name} ${censusValue(version)} is not a comparable version`);
    else if (verdict === "unusable") {
      (fatal ? fails : warns).push(unusableText(name, version, range));
    } else if (verdict === "newer") {
      passes.push(`${name} ${version} is newer than the last tested ${range.testedUpTo}`);
    } else passes.push(`${name} ${version} is supported`);
  };
  one("claude", found.claude, supported.claude, true);
  if (found.swttch !== undefined) one("swttch", found.swttch, supported.swttch, false);
  const title = found.swttch === undefined ? "Claude Code version" : TITLES.versions;
  return checkFrom("versions", title, { fails, warns, passes });
}

function unusableText(name: string, version: string, range: VersionRange): string {
  return range.knownBad.includes(version)
    ? `${name} ${censusValue(version)} is known to be bad (supported-versions.json)`
    : `${name} ${censusValue(version)} is below the minimum ${range.minimum} (supported-versions.json)`;
}

/**
 * Missing required keys and values that fail `AgentRow` fail; unknown keys and unknown
 * `kind`/`status` values warn.
 */
function rowFindings(census: RowCensus): { fails: string[]; warns: string[] } {
  const fails: string[] = [];
  const warns: string[] = [];
  for (const field of census.invalidFields ?? []) {
    fails.push(`row field ${field} does not match AgentRow`);
  }
  for (const keys of census.keySets) {
    for (const key of AGENT_ROW_REQUIRED_KEYS) {
      if (!keys.includes(key)) fails.push(`row missing required key ${key}`);
    }
    for (const key of keys) {
      if (!AGENT_ROW_KNOWN_KEYS.includes(key)) warns.push(`unknown row key ${key}`);
    }
  }
  for (const field of ["kind", "status"] as const) {
    for (const value of census.values[field]) {
      if (!AGENT_ROW_KNOWN_VALUES[field].includes(value)) {
        warns.push(`unknown ${field} value ${censusValue(value)}`);
      }
    }
  }
  return { fails, warns };
}

/** `agents.live` / `agents.fixture`: one `claude agents --json` read against `AgentRow`. */
export function agentsCheck(id: "agents.live" | "agents.fixture", read: AgentsRead | null): Check {
  const title = TITLES[id];
  if (read === null) return checkFrom(id, title, { warns: ["not in fixture"] });
  if (!read.ok) return checkFrom(id, title, { fails: [read.problem] });
  if (read.census.keySets.length === 0) {
    return checkFrom(id, title, { warns: ["no rows to check (no session listed)"] });
  }
  return checkFrom(id, title, {
    ...rowFindings(read.census),
    passes: [`${read.census.keySets.length} key set(s) match AgentRow`],
  });
}

/** `agents.census`: the core's last polled row keys and its unknown `status` values. */
export function agentsCensusCheck(poll: { rowKeySets: string[][]; unknownStatuses: string[] }) {
  const title = TITLES["agents.census"];
  const unknown = poll.unknownStatuses.map((value) => `unknown status value ${censusValue(value)}`);
  if (poll.rowKeySets.length === 0) {
    return checkFrom("agents.census", title, { warns: ["not observed", ...unknown] });
  }
  const findings = rowFindings({ keySets: poll.rowKeySets, values: { kind: [], status: [] } });
  return checkFrom("agents.census", title, {
    fails: findings.fails,
    warns: [...findings.warns, ...unknown],
    passes: [`${poll.rowKeySets.length} key set(s) match AgentRow`],
  });
}

/**
 * `hooks.fields`: each `events.json` event against its field sets (live: one union set from the
 * census; fixture: one set per payload, so a rename in one payload is drift). A missing
 * required field fails as `<Event>: missing <field>`; an event with no set warns as not observed.
 */
export function hookFieldsCheck(
  fieldSets: Record<string, string[][]> | null,
  events: readonly EventFields[],
  seen?: HookSeen,
): Check {
  const title = TITLES["hooks.fields"];
  if (fieldSets === null) return checkFrom("hooks.fields", title, { warns: ["not in fixture"] });
  const fails: string[] = [];
  const warns: string[] = [];
  let observed = 0;
  for (const { event, requiredFields, epic } of events) {
    // Drift of an event added after E01 names its epic, so the user sees which feature breaks.
    const suffix = epic !== undefined && epic !== "E01" ? ` (${epic})` : "";
    const sets = Object.hasOwn(fieldSets, event) ? (fieldSets[event] ?? []) : [];
    if (sets.length === 0) {
      warns.push(`${event}: not observed`);
      continue;
    }
    observed += 1;
    for (const fields of sets) {
      for (const field of requiredFields) {
        if (!fields.includes(field)) fails.push(`${event}: missing ${field}${suffix}`);
      }
    }
    if (seen) staleFindings(event, requiredFields, seen, fails, warns, suffix);
  }
  return checkFrom("hooks.fields", title, {
    fails,
    warns,
    passes: [`${observed} event(s) hold their required fields`],
  });
}

/** Keys the hub reads of a subagent's `meta.json` (E04 AD-70): `finished` is added at its end. */
export const SUBAGENT_META_REQUIRED = ["toolUseId", "requestShape"] as const;

/**
 * `subagents.trace` (E04 AD-70): the key sets of the subagents' `meta.json` files (live: those the
 * core read; fixture: the recorded files) against `toolUseId` and `requestShape`, which the
 * subagent link and shape come from. `finished` is only expected once a subagent ended, so its
 * absence from every set warns. Null (no file in the fixture) warns; no set (none read yet) warns.
 */
export function subagentTraceCheck(keySets: string[][] | null, source: "fixture" | "live"): Check {
  const title = TITLES["subagents.trace"];
  if (keySets === null) return checkFrom("subagents.trace", title, { warns: ["not in fixture"] });
  if (keySets.length === 0) {
    return checkFrom("subagents.trace", title, {
      warns: [
        source === "live" ? "not observed (no subagent started yet)" : "no meta.json in fixture",
      ],
    });
  }
  const fails: string[] = [];
  const warns: string[] = [];
  for (const keys of keySets) {
    for (const key of SUBAGENT_META_REQUIRED) {
      if (!keys.includes(key)) fails.push(`meta.json: missing ${key}`);
    }
  }
  if (!keySets.some((keys) => keys.includes("finished"))) {
    warns.push("finished not observed (added when a subagent ends)");
  }
  return checkFrom("subagents.trace", title, {
    fails: [...new Set(fails)],
    warns,
    passes: [`${keySets.length} key set(s) hold ${SUBAGENT_META_REQUIRED.join(", ")}`],
  });
}

/** The key names of the recorded `can_use_tool` requests, or why there are none to check. */
export type CanUseToolRead =
  | { ok: true; keySets: string[][]; fixtureVersion?: string }
  | { ok: false; problem: string };

/**
 * Keys the host reads on the CLI's `can_use_tool` control request (E03 AD-60): the tool, its
 * input and the call id the hub matches the request to (`permission_suggestions` and `agent_id`
 * are absent when there are none).
 */
export const CAN_USE_TOOL_REQUIRED = ["tool_name", "input", "tool_use_id"] as const;

/**
 * `permission.prompt` (E03 AD-60): the key sets of the recorded `can_use_tool` requests (live:
 * the file of the installed Claude version; fixture: `can-use-tool.json`) against
 * `CAN_USE_TOOL_REQUIRED`. Null (no recording) warns; an unusable one fails. Names only.
 */
export function permissionPromptCheck(
  input: CanUseToolRead | null,
  missing = "not in fixture",
): Check {
  const title = TITLES["permission.prompt"];
  if (input === null) return checkFrom("permission.prompt", title, { warns: [missing] });
  if (!input.ok) return checkFrom("permission.prompt", title, { fails: [input.problem] });
  if (input.keySets.length === 0) {
    return checkFrom("permission.prompt", title, { warns: ["no can_use_tool request recorded"] });
  }
  const fails: string[] = [];
  for (const keys of input.keySets) {
    for (const key of CAN_USE_TOOL_REQUIRED) {
      if (!keys.includes(key)) fails.push(`can_use_tool: missing ${key} (E03)`);
    }
  }
  return checkFrom("permission.prompt", title, {
    fails: [...new Set(fails)],
    passes: [
      `${input.keySets.length} request(s) hold ${CAN_USE_TOOL_REQUIRED.join(", ")}${fallbackNote(input.fixtureVersion)}`,
    ],
  });
}

/** Hook field last-seen times from the core's census (ISO strings; null: unknown). */
export interface HookSeen {
  now: number;
  times: Record<string, Record<string, string | null>>;
}

/**
 * Staleness (E02 story 7): for an event seen within 7 days, a field not seen for longer fails
 * when `events.json` requires it and warns otherwise. Unknown times (a census persisted before
 * times were kept) and events not seen within 7 days give no verdict.
 */
function staleFindings(
  event: string,
  required: readonly string[],
  seen: HookSeen,
  fails: string[],
  warns: string[],
  suffix = "",
): void {
  const times = Object.hasOwn(seen.times, event) ? seen.times[event] : undefined;
  if (!times) return;
  const at = Object.entries(times).flatMap(([field, time]) => {
    const ms = time === null ? Number.NaN : Date.parse(time);
    return Number.isFinite(ms) ? [[field, ms] as const] : [];
  });
  const latest = Math.max(...at.map(([, ms]) => ms));
  if (at.length === 0 || seen.now - latest > HOOK_FIELD_STALE_MS) return;
  for (const [field, ms] of at) {
    if (seen.now - ms <= HOOK_FIELD_STALE_MS) continue;
    (required.includes(field) ? fails : warns).push(
      `${event}: ${field} not seen in 7 days${required.includes(field) ? suffix : ""}`,
    );
  }
}

/**
 * `swttch.capabilities`: every backend lists the actions E02–E04 need. A missing E02 action
 * fails; a missing E03/E04 one warns; no backend warns.
 */
export function swttchCheck(input: SwttchInput | null): Check {
  const title = TITLES["swttch.capabilities"];
  if (input === null) return checkFrom("swttch.capabilities", title, { warns: ["not in fixture"] });
  const warns: string[] = [];
  const fails: string[] = [];
  if (input.backends.length === 0) {
    const health = input.health === null ? "" : ` (health.swttch=${censusValue(input.health)})`;
    warns.push(`no backend answered capabilities${health}`);
  } else if (input.health !== null && input.health !== "ok") {
    warns.push(`health.swttch=${censusValue(input.health)}`);
  }
  for (const backend of input.backends) {
    for (const [action, epic] of SWTTCH_ACTIONS) {
      if (backend.actions.includes(action)) continue;
      (epic === "E02" ? fails : warns).push(`${action} missing (needed by ${epic})`);
    }
  }
  return checkFrom("swttch.capabilities", title, {
    fails,
    warns,
    passes: [
      `${input.backends.length} backend(s) list ${SWTTCH_ACTIONS.map(([a]) => a).join(", ")}`,
    ],
  });
}

/** `history.sdk`: one `listSessions({dir: <first root>, limit: 1})` item's keys. */
export function historyCheck(input: HistoryInput | null): Check {
  const title = TITLES["history.sdk"];
  if (input === null) return checkFrom("history.sdk", title, { warns: ["not in fixture"] });
  if (input.status === "no_project") {
    return checkFrom("history.sdk", title, { warns: ["no registered project"] });
  }
  if (input.status === "empty") {
    return checkFrom("history.sdk", title, { warns: ["the first project has no session"] });
  }
  if (input.status === "failing") {
    return checkFrom("history.sdk", title, { fails: ["listSessions failed"] });
  }
  return checkFrom("history.sdk", title, {
    fails: HISTORY_KEYS.filter((key) => !input.keys.includes(key)).map(
      (key) => `listSessions item missing ${key}`,
    ),
    passes: [`listSessions item holds ${HISTORY_KEYS.join(", ")}`],
  });
}

/** The messages of one recorded or live conversation read, or why there are none. */
export type ConversationRead =
  | { ok: true; messages: unknown[]; fixtureVersion?: string }
  | { ok: false; problem: string };

/** ` (recorded with Claude Code X, the newest recorded one not newer than the installed)` or nothing. */
function fallbackNote(fixtureVersion: string | undefined): string {
  return fixtureVersion === undefined
    ? ""
    : ` (recorded with Claude Code ${fixtureVersion}, the newest recording not newer than the installed one)`;
}

/** Keys the hub reads on every SDK user/assistant message. */
export const MESSAGE_KEYS = [
  "type",
  "uuid",
  "session_id",
  "message",
  "parent_tool_use_id",
] as const;
/** Keys the hub reads on the content blocks it maps. */
export const BLOCK_KEYS: Readonly<Record<string, readonly string[]>> = {
  text: ["text"],
  thinking: ["thinking"],
  tool_use: ["id", "name", "input"],
  tool_result: ["tool_use_id", "content"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `conversation.sdk`: the SDK's message shapes against what the hub's mapper reads. Each
 * user/assistant message must hold `MESSAGE_KEYS` and each mapped content block its
 * `BLOCK_KEYS` (`tool_use: missing input`); any item the real mapper cannot place fails too.
 * Names only: no message text leaves this function.
 */
export function conversationSdkCheck(
  input: ConversationRead | null,
  missing = "not in fixture",
): Check {
  const title = TITLES["conversation.sdk"];
  if (input === null) return checkFrom("conversation.sdk", title, { warns: [missing] });
  if (!input.ok) return checkFrom("conversation.sdk", title, { fails: [input.problem] });
  if (input.messages.length === 0) {
    return checkFrom("conversation.sdk", title, { warns: ["no messages to check"] });
  }
  const fails: string[] = [];
  for (const message of input.messages) {
    if (!isRecord(message)) continue;
    const type = message.type;
    if (type !== "user" && type !== "assistant") continue;
    for (const key of MESSAGE_KEYS) {
      if (!(key in message)) fails.push(`${type}: missing ${key}`);
    }
    const body = message.message;
    const content = isRecord(body) ? body.content : undefined;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isRecord(block) || typeof block.type !== "string") continue;
      const keys = Object.hasOwn(BLOCK_KEYS, block.type) ? BLOCK_KEYS[block.type] : undefined;
      for (const key of keys ?? []) {
        if (!(key in block)) fails.push(`${block.type}: missing ${key}`);
      }
    }
  }
  for (const item of flatItems(mapMessages(input.messages))) {
    if (item.kind !== "unrecognized") continue;
    const { type, subtype } = item.raw ?? { type: "unknown", subtype: null };
    fails.push(
      `unrecognized ${censusValue(type)}${subtype === null ? "" : `/${censusValue(subtype)}`}`,
    );
  }
  return checkFrom("conversation.sdk", title, {
    fails,
    passes: [
      `${input.messages.length} message(s) hold the keys the mapper reads${fallbackNote(input.fixtureVersion)}`,
    ],
  });
}

/** `conversation.census`: items the running core could not map since it started. */
export function conversationCensusCheck(
  unrecognized: ReadonlyArray<{ type: string; subtype: string | null }> | undefined,
): Check {
  const title = TITLES["conversation.census"];
  if (unrecognized === undefined) {
    return checkFrom("conversation.census", title, { warns: ["the core reports no census"] });
  }
  return checkFrom("conversation.census", title, {
    fails: unrecognized.map(
      (item) =>
        `unrecognized ${censusValue(item.type)}${item.subtype === null ? "" : `/${censusValue(item.subtype)}`}`,
    ),
    passes: ["every conversation item the core read was mapped"],
  });
}

/** `host.protocol`: the core and this checkout speak the same session host protocol. */
export function hostProtocolCheck(reported: number | undefined): Check {
  const title = TITLES["host.protocol"];
  if (reported === undefined) {
    return checkFrom("host.protocol", title, { warns: ["the core reports no host protocol"] });
  }
  return checkFrom("host.protocol", title, {
    fails:
      reported === HOST_PROTOCOL_VERSION
        ? []
        : [`the core speaks host protocol ${reported}, this checkout ${HOST_PROTOCOL_VERSION}`],
    passes: [`host protocol ${HOST_PROTOCOL_VERSION}`],
  });
}

/**
 * `sdk.version`: the installed Agent SDK against `supported-versions.json`. Live, an unreadable
 * or unsupported one fails (the mapping was recorded against listed versions only); in a
 * fixture it is the version the fixture was recorded with, and only warns. `pin` is the version
 * a bundle's `bundle.json` names (FB-105): the installed one must be it, and `setup` puts it back.
 */
export function sdkVersionCheck(
  found: string | null,
  supported: VersionRange,
  mode: "live" | "fixture",
  pin: string | null = null,
): Check {
  const title = TITLES["sdk.version"];
  const problems: string[] = [];
  const verdict = found === null ? null : verdictOf(found, supported);
  if (found === null) {
    problems.push(mode === "live" ? "installed SDK version cannot be read" : "not in fixture");
  } else if (verdict === null) {
    problems.push(`sdk ${censusValue(found)} is not a comparable version`);
  } else if (verdict === "unusable") problems.push(unusableText("sdk", found, supported));
  const live = mode === "live";
  if (live && pin !== null && found !== pin) {
    problems.push(`this release needs sdk ${pin}; run "agent-hub setup"`);
  }
  return checkFrom("sdk.version", title, {
    fails: live ? problems : [],
    warns: live ? [] : problems,
    passes: [
      verdict === "newer"
        ? `sdk ${found} is newer than the last tested ${supported.testedUpTo}`
        : `sdk ${found} is supported`,
    ],
  });
}

/**
 * Why the hook block in `settings` does not equal `events.json`, or none: each event holds
 * exactly one agent-hub group deep-equal to `buildBlock`'s, and no other event holds one.
 */
export function blockProblems(
  settings: unknown,
  events: readonly EventEntry[],
  shim: string,
  stateDir: string,
  form: HookForm = POSIX_FORM,
): string[] {
  if (!isJsonObject(settings)) return ["settings.json does not hold a JSON object"];
  const hooks = isJsonObject(settings.hooks) ? settings.hooks : {};
  const problems: string[] = [];
  const expected = buildBlock(events, shim, stateDir, form);
  for (const { event, group } of expected) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const ours = groups.filter((g) => isAgentHubGroup(g, shim));
    if (ours.length !== 1) problems.push(`${event}: ${ours.length} agent-hub groups, expected 1`);
    else if (!isDeepStrictEqual(ours[0], group)) {
      problems.push(`${event}: agent-hub group differs from events.json`);
    }
  }
  const named = new Set(expected.map((e) => e.event));
  for (const [event, groups] of Object.entries(hooks)) {
    if (named.has(event) || !Array.isArray(groups)) continue;
    if (groups.some((g) => isAgentHubGroup(g, shim))) {
      problems.push(`${event}: agent-hub group for an event not in events.json`);
    }
  }
  return problems;
}

/**
 * Why the installed agent-hub `PermissionRequest` hook does not hold the prompt for as long as
 * `events.json` says (E03 AD-52, AD-60), or none: it must exist, carry `timeout` equal to the
 * entry's `timeoutSec`, and must not be `async: true`. The hook is found by its command
 * (`…agent-hub-hook PermissionRequest …`), so a fixture's settings file needs no shim path.
 */
export function holdProblems(settings: unknown, events: readonly EventEntry[]): string[] {
  const entry = events.find((e) => e.event === "PermissionRequest");
  if (!entry) return ["events.json has no PermissionRequest entry"];
  if (!isJsonObject(settings)) return ["settings.json does not hold a JSON object"];
  const hooks = isJsonObject(settings.hooks) ? settings.hooks : {};
  const groups = Array.isArray(hooks.PermissionRequest) ? hooks.PermissionRequest : [];
  const ours = groups.flatMap((group: unknown) =>
    isJsonObject(group) && Array.isArray(group.hooks)
      ? group.hooks.filter(
          (hook: unknown) =>
            isJsonObject(hook) &&
            typeof hook.command === "string" &&
            (/agent-hub-hook['"]?\s+PermissionRequest(\s|$)/.test(hook.command) ||
              (Array.isArray(hook.args) &&
                typeof hook.args[0] === "string" &&
                hook.args[0].endsWith("agent-hub-hook.mjs") &&
                hook.args[1] === "PermissionRequest")),
        )
      : [],
  );
  if (ours.length === 0) return ["no agent-hub PermissionRequest hook is installed"];
  const problems: string[] = [];
  for (const hook of ours) {
    if (!isJsonObject(hook)) continue;
    if (hook.timeout !== entry.timeoutSec) {
      problems.push(
        `PermissionRequest timeout is ${censusValue(String(hook.timeout))}, events.json says ${entry.timeoutSec}`,
      );
    }
    if (hook.async === true) {
      problems.push("PermissionRequest is async: true (a held hook must be synchronous)");
    }
  }
  return problems;
}

/** What doctor found about Claude's part of an install (gathered only when its manifest part is valid). */
export interface InstallFacts {
  /** `blockProblems`, or the reason settings.json could not be read. */
  blockProblems: string[];
  /** `holdProblems`, or the reason settings.json could not be read. */
  holdProblems: string[];
  shimExecutable: boolean;
  /** The installed script is not this version's (the core replaces it at its start). */
  shimStale?: boolean;
  /** The core runs without hooks: it could not make its hook socket (`HOOKS_OFF` in `hook.url`). */
  hooksOff?: boolean;
  /** The shim is the node script (Windows): a file to run through node, so "present", not "executable". */
  shimIsNodeScript?: boolean;
  mcp: McpFacts;
}

/** What the manifest says install added for the share tool, and what is there now. */
export interface McpFacts {
  /** `mcpServerAdded`: install ran `claude mcp add`. */
  serverExpected: boolean;
  /** `allowRuleAdded`: install added the allow rule. */
  allowRuleExpected: boolean;
  /** `mcpGet`, or null when it was not asked. */
  serverState: McpState | null;
  /** The rule is in `permissions.allow`; null when settings.json could not be read. */
  allowRulePresent: boolean | null;
}

export const INSTALL_CHECKS = [
  ["install.block", "Hook block equals events.json"],
  ["install.shim", "Hook shim is executable"],
  ["install.mcp", "Share MCP server and allow rule are in place"],
  ["install.hold", "PermissionRequest is held 24 h"],
] as const;

/**
 * Claude's install checks (the service ones are the CLI's). `facts` null (no valid manifest: a
 * dev or e2e home) warns each as "not installed in this home"; `"skip"` (fixture mode) skips
 * each, except `install.hold`, which runs over the fixture's `settings.json` when it holds one
 * (`fixtureHold`: its `holdProblems`; null: no such file).
 */
export function installChecks(
  facts: InstallFacts | null | "skip",
  fixtureHold: string[] | null = null,
): Check[] {
  if (facts === "skip") {
    return INSTALL_CHECKS.map(([id, title]) =>
      id === "install.hold" && fixtureHold !== null
        ? checkFrom(id, title, {
            fails: fixtureHold,
            passes: ["PermissionRequest timeout equals events.json and the hook is synchronous"],
          })
        : { id, title, status: "skip" as const, details: ["fixture mode"] },
    );
  }
  if (facts === null) {
    return INSTALL_CHECKS.map(([id, title]) =>
      checkFrom(id, title, { warns: ["not installed in this home"] }),
    );
  }
  const [block, shim, mcp, hold] = INSTALL_CHECKS;
  const mcpFails: string[] = [];
  if (facts.mcp.serverExpected && facts.mcp.serverState === "dead") {
    mcpFails.push("MCP server agent-hub is registered at another place; run agent-hub install");
  } else if (
    facts.mcp.serverExpected &&
    facts.mcp.serverState !== "ours" &&
    facts.mcp.serverState !== "stale"
  ) {
    mcpFails.push(`MCP server agent-hub is ${facts.mcp.serverState ?? "unknown"}, not ours`);
  }
  if (facts.mcp.allowRuleExpected && facts.mcp.allowRulePresent !== true) {
    mcpFails.push("the share tool's allow rule is missing from settings.json");
  }
  const mcpNone = !facts.mcp.serverExpected && !facts.mcp.allowRuleExpected;
  const stale = [
    ...(facts.shimStale === true
      ? ["the installed hook script is not this version's: run agent-hub restart"]
      : []),
    ...(facts.hooksOff === true
      ? [
          "the hub gets no hooks: its socket hook.sock could not be made (the core's log names the error under hook_channel_off)",
        ]
      : []),
  ];
  return [
    checkFrom(block[0], block[1], {
      fails: facts.blockProblems,
      passes: ["one agent-hub group per events.json event"],
    }),
    facts.shimIsNodeScript === true
      ? checkFrom(shim[0], "Hook shim is installed", {
          fails: facts.shimExecutable ? stale : ["the hook shim script is missing"],
          passes: ["the hook shim script is present"],
        })
      : checkFrom(shim[0], shim[1], {
          fails: facts.shimExecutable ? stale : ["the hook shim is missing or not executable"],
          passes: ["the hook shim is executable"],
        }),
    checkFrom(mcp[0], mcp[1], {
      fails: mcpFails,
      warns: mcpNone ? ["the manifest records no MCP server or allow rule"] : [],
      passes: ["the MCP server is ours and the allow rule is present"],
    }),
    checkFrom(hold[0], hold[1], {
      fails: facts.holdProblems,
      passes: ["PermissionRequest timeout equals events.json and the hook is synchronous"],
    }),
  ];
}

/** A check that could not run (e.g. the core did not answer). */
export function skipped(id: keyof typeof TITLES, why: string): Check {
  return { id, title: TITLES[id], status: "skip", details: [why] };
}
