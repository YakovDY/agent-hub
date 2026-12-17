/**
 * `doctor --fixture <dir>` (story 1.11, R9): the same checks over recorded files instead of
 * live sources. Known files, each optional (a missing one makes its check warn "not in
 * fixture"); none present, a missing dir or invalid JSON make doctor exit 2:
 *
 * - `hooks.json` — `{claudeVersion, sequences[].hooks[].payload}`: one field set per payload;
 * - `agents-json.json` — the rows of one `claude agents --json`;
 * - `list-sessions.json` — `{dirs[].sessions[]}`: the first session of the first dir with one;
 * - `capabilities.json` — a Swttch `capabilities` reply (`actions`, `version`);
 * - `subagent-meta.json` — `{files: [<one subagent meta.json object>, ...]}` (E04): the key names
 *   of each file;
 * - `can-use-tool.json` — `{claudeVersion?, requests: [{<key>: "<redacted>"}]}` (E03): the key names
 *   of each `can_use_tool` request;
 * - `versions.json` — `{claude?, swttch?}` overrides of the versions found above;
 * - `settings.json` — a Claude Code settings file (E03): only `install.hold` runs over it, on the
 *   installed agent-hub `PermissionRequest` hook (its `timeout`, and that it is not `async`);
 * - `conversation/session.json` — `{sdkVersion, messages, subagents}`: SDK message shapes.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentsRead,
  type CanUseToolRead,
  type ConversationRead,
  type HistoryInput,
  isStringArray,
  type SwttchInput,
} from "./checks.ts";
import { agentsReadOf, canUseToolReadOf, conversationReadOf } from "./sources.ts";

export const FIXTURE_FILES = [
  "hooks.json",
  "agents-json.json",
  "list-sessions.json",
  "capabilities.json",
  "subagent-meta.json",
  "can-use-tool.json",
  "versions.json",
  "settings.json",
  "conversation/session.json",
] as const;

/** The fixture dir is unusable: doctor itself cannot run (exit 2). */
export class FixtureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixtureError";
  }
}

export interface FixtureSources {
  claudeVersion: string | null;
  swttchVersion: string | null;
  /** Null when `hooks.json` is absent. */
  hookFieldSets: Record<string, string[][]> | null;
  /** Null when `agents-json.json` is absent. */
  agents: AgentsRead | null;
  /** Null when `list-sessions.json` is absent. */
  history: HistoryInput | null;
  /** Null when `capabilities.json` is absent. */
  swttch: SwttchInput | null;
  /** Key sets of the subagent `meta.json` files; null when `subagent-meta.json` is absent. */
  subagentMeta: string[][] | null;
  /** The key sets of the recorded `can_use_tool` requests; null when `can-use-tool.json` is absent. */
  canUseTool: CanUseToolRead | null;
  /** The parsed `settings.json` (any JSON); null when absent. */
  settings: unknown;
  /** Null when `conversation/session.json` is absent. */
  conversation: ConversationRead | null;
  /** The SDK version `conversation/session.json` was recorded with, if it says. */
  sdkVersion: string | null;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 32 ? value : null;
}

/** Field sets per `hook_event_name`, one per payload (names only). */
export function hookFieldSetsOf(hooks: unknown): Record<string, string[][]> {
  if (!isObject(hooks) || !Array.isArray(hooks.sequences)) {
    throw new FixtureError("hooks.json has no sequences list");
  }
  const sets: Record<string, string[][]> = {};
  for (const sequence of hooks.sequences) {
    if (!isObject(sequence) || !Array.isArray(sequence.hooks)) {
      throw new FixtureError("hooks.json has a sequence without hooks");
    }
    for (const hook of sequence.hooks) {
      const payload = isObject(hook) ? hook.payload : undefined;
      if (!isObject(payload)) throw new FixtureError("hooks.json has a hook without payload");
      const event = payload.hook_event_name;
      if (typeof event !== "string" || !/^[A-Za-z]{1,64}$/.test(event)) continue;
      const fields = Object.keys(payload).filter((key) => key.length > 0 && key.length <= 64);
      const list = sets[event] ?? [];
      list.push(fields.sort());
      sets[event] = list;
    }
  }
  return sets;
}

/** The top-level keys of the first session of the first dir that has one. */
export function historyOf(listSessions: unknown): HistoryInput {
  if (!isObject(listSessions) || !Array.isArray(listSessions.dirs)) {
    throw new FixtureError("list-sessions.json has no dirs list");
  }
  for (const dir of listSessions.dirs) {
    const sessions = isObject(dir) ? dir.sessions : undefined;
    if (!Array.isArray(sessions) || sessions.length === 0) continue;
    const first: unknown = sessions[0];
    const keys = isObject(first) ? Object.keys(first) : [];
    return { status: "ok", keys: keys.filter((key) => key.length <= 64).sort() };
  }
  return { status: "empty", keys: [] };
}

/** The top-level key names of each file of `subagent-meta.json` (names only). */
export function subagentMetaKeySetsOf(meta: unknown): string[][] {
  if (!isObject(meta) || !Array.isArray(meta.files)) {
    throw new FixtureError("subagent-meta.json has no files list");
  }
  return meta.files.map((file: unknown) => {
    if (!isObject(file))
      throw new FixtureError("subagent-meta.json has a file that is not an object");
    return Object.keys(file)
      .filter((key) => key.length > 0 && key.length <= 64)
      .sort();
  });
}

function readJson(path: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new FixtureError(`${name} is not valid JSON`);
  }
}

export function readFixture(dir: string): FixtureSources {
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new FixtureError("the fixture dir does not exist or is not a directory");
  const present = FIXTURE_FILES.filter((name) => existsSync(join(dir, name)));
  if (present.length === 0) {
    throw new FixtureError(`the fixture dir holds none of ${FIXTURE_FILES.join(", ")}`);
  }
  const read = (name: (typeof FIXTURE_FILES)[number]) =>
    present.includes(name) ? readJson(join(dir, name), name) : undefined;

  const objectOrAbsent = (name: (typeof FIXTURE_FILES)[number]): Json | undefined => {
    const value = read(name);
    if (value === undefined || isObject(value)) return value;
    throw new FixtureError(`${name} must hold an object`);
  };
  const hooks = read("hooks.json");
  const agents = read("agents-json.json");
  const sessions = read("list-sessions.json");
  const conversationRaw = read("conversation/session.json");
  const capabilities = objectOrAbsent("capabilities.json");
  const versions = objectOrAbsent("versions.json");
  const subagentMeta = read("subagent-meta.json");
  const settings = read("settings.json");
  const canUseTool = read("can-use-tool.json");
  const canUseToolRead = canUseTool === undefined ? null : canUseToolReadOf(canUseTool);
  if (canUseToolRead !== null && !canUseToolRead.ok) throw new FixtureError(canUseToolRead.problem);

  const backend =
    capabilities === undefined
      ? null
      : {
          actions: isStringArray(capabilities.actions)
            ? capabilities.actions.filter((a) => a.length <= 64)
            : [],
          version: stringOrNull(capabilities.version),
        };
  return {
    claudeVersion:
      stringOrNull(versions?.claude) ??
      (isObject(hooks) ? stringOrNull(hooks.claudeVersion) : null),
    swttchVersion: stringOrNull(versions?.swttch) ?? backend?.version ?? null,
    hookFieldSets: hooks === undefined ? null : hookFieldSetsOf(hooks),
    agents: agents === undefined ? null : agentsReadOf(JSON.stringify(agents)),
    history: sessions === undefined ? null : historyOf(sessions),
    swttch: backend === null ? null : { health: null, backends: [backend] },
    subagentMeta: subagentMeta === undefined ? null : subagentMetaKeySetsOf(subagentMeta),
    canUseTool: canUseToolRead,
    settings: settings === undefined ? null : settings,
    conversation: conversationRaw === undefined ? null : conversationReadOf(conversationRaw),
    sdkVersion: isObject(conversationRaw) ? stringOrNull(conversationRaw.sdkVersion) : null,
  };
}
