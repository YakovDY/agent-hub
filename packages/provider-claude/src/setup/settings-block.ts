/**
 * The `agent-hub` hook block in `~/.claude/settings.json` (C4, AD-28): every matcher group
 * with at least one hook whose `command`s all start with the absolute shim path (plain or
 * shell-quoted). No marker keys. Pure functions over parsed JSON; the caller does the I/O.
 */
import { readFileSync } from "node:fs";
import { type HookForm, POSIX_FORM } from "./hook-form.ts";

export interface EventEntry {
  event: string;
  async: boolean;
  timeoutSec: number;
  maxTimeSec: number;
}

/** Reads `events.json` (`{version, events: [{event, async, timeoutSec, maxTimeSec, …}]}`). */
export function readEvents(path: string): EventEntry[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { events?: unknown };
  if (!Array.isArray(raw.events)) throw new Error(`${path}: no events list`);
  return raw.events.map((entry: unknown) => {
    const e = entry as Record<string, unknown>;
    if (
      typeof e.event !== "string" ||
      !/^[A-Za-z]+$/.test(e.event) ||
      typeof e.async !== "boolean" ||
      typeof e.timeoutSec !== "number" ||
      typeof e.maxTimeSec !== "number"
    ) {
      throw new Error(`${path}: malformed event entry`);
    }
    return { event: e.event, async: e.async, timeoutSec: e.timeoutSec, maxTimeSec: e.maxTimeSec };
  });
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** Single-quotes `word` for `sh`. */
export function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** `word` as is when it needs no quoting for `sh`, else single-quoted. */
export function shellWord(word: string): string {
  return SAFE_WORD.test(word) ? word : shellQuote(word);
}

type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function startsWithShim(command: string, shim: string): boolean {
  for (const prefix of new Set([shim, shellQuote(shim), shellWord(shim)])) {
    if (!command.startsWith(prefix)) continue;
    const next = command.charAt(prefix.length);
    // The shim path itself, not a longer file name that shares its prefix.
    if (next === "" || /\s/.test(next)) return true;
  }
  return false;
}

/** Exec form written on win32: `command` is a string and `args[0]` is the Node shim. */
function isNodeShimHook(hook: JsonObject, shim: string): boolean {
  return (
    typeof hook.command === "string" && Array.isArray(hook.args) && hook.args[0] === `${shim}.mjs`
  );
}

/** True when `group` is part of the `agent-hub` block for this shim path (either form). */
export function isAgentHubGroup(group: unknown, shim: string): boolean {
  if (!isJsonObject(group)) return false;
  const hooks = group.hooks;
  if (!Array.isArray(hooks) || hooks.length === 0) return false;
  return hooks.every(
    (hook) =>
      isJsonObject(hook) &&
      typeof hook.command === "string" &&
      (startsWithShim(hook.command, shim) || isNodeShimHook(hook, shim)),
  );
}

/**
 * One matcher group (no `matcher` key) per events entry: `<shim> <Event> <maxTimeSec> <stateDir>`
 * as a command string (posix), or exec form `node <shim>.mjs <Event> <maxTimeSec> <stateDir>`.
 */
export function buildBlock(
  events: readonly EventEntry[],
  shim: string,
  stateDir: string,
  form: HookForm = POSIX_FORM,
): Array<{ event: string; group: JsonObject }> {
  return events.map((entry) => ({
    event: entry.event,
    group: {
      hooks: [
        {
          type: "command",
          ...(form.kind === "node"
            ? {
                command: form.nodePath,
                args: [`${shim}.mjs`, entry.event, String(entry.maxTimeSec), stateDir],
              }
            : {
                command: `${shellWord(shim)} ${entry.event} ${entry.maxTimeSec} ${shellWord(stateDir)}`,
              }),
          ...(entry.async ? { async: true } : {}),
          timeout: entry.timeoutSec,
        },
      ],
    },
  }));
}

/**
 * Why `settings` cannot take the block, or null: it must be a JSON object, its `hooks` (if
 * present) an object, and each hook event value an array.
 */
export function settingsShapeProblem(settings: unknown): string | null {
  if (!isJsonObject(settings)) return "settings.json must hold a JSON object";
  const permissions = settings.permissions;
  if (permissions !== undefined) {
    if (!isJsonObject(permissions)) return "settings.json `permissions` must be an object";
    if (permissions.allow !== undefined && !Array.isArray(permissions.allow)) {
      return "settings.json permissions.allow must be an array";
    }
  }
  if (settings.hooks === undefined) return null;
  if (!isJsonObject(settings.hooks)) return "settings.json `hooks` must be an object";
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) return `settings.json hooks.${event} must be an array`;
  }
  return null;
}

export interface StripResult {
  settings: JsonObject;
  /** Number of `agent-hub` groups removed. */
  removed: number;
}

/**
 * Removes every `agent-hub` group. With `dropEmptied`, an event array or the `hooks` object
 * that this removal emptied is deleted (uninstall); without it, emptied containers stay in
 * place so a re-install writes the same bytes. Returns a new object; key order is kept.
 */
export function stripBlock(
  settings: JsonObject,
  shim: string,
  options: { dropEmptied: boolean },
): StripResult {
  const out: JsonObject = structuredClone(settings);
  const hooks = out.hooks;
  if (!isJsonObject(hooks)) return { settings: out, removed: 0 };
  let removed = 0;
  let droppedEvent = false;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((group) => !isAgentHubGroup(group, shim));
    const count = groups.length - kept.length;
    if (count === 0) continue;
    removed += count;
    if (options.dropEmptied && kept.length === 0) {
      delete hooks[event];
      droppedEvent = true;
    } else {
      hooks[event] = kept;
    }
  }
  if (options.dropEmptied && droppedEvent && Object.keys(hooks).length === 0) delete out.hooks;
  return { settings: out, removed };
}

/** Strips any old block (keeping emptied containers) and appends one group per event. */
export function applyBlock(
  settings: JsonObject,
  events: readonly EventEntry[],
  shim: string,
  stateDir: string,
  form: HookForm = POSIX_FORM,
): StripResult {
  const problem = settingsShapeProblem(settings);
  if (problem) throw new Error(problem);
  const stripped = stripBlock(settings, shim, { dropEmptied: false });
  const out = stripped.settings;
  if (!isJsonObject(out.hooks)) out.hooks = {};
  const hooks = out.hooks as JsonObject;
  for (const { event, group } of buildBlock(events, shim, stateDir, form)) {
    const groups = hooks[event];
    if (Array.isArray(groups)) groups.push(group);
    else hooks[event] = [group];
  }
  return { settings: out, removed: stripped.removed };
}

/** Settings bytes as the installer writes them: 2-space JSON plus a newline. */
export function formatSettings(settings: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

/** True when the parsed `settings` hold at least one `agent-hub` group. */
export function hasBlock(settings: unknown, shim: string): boolean {
  if (!isJsonObject(settings) || !isJsonObject(settings.hooks)) return false;
  return Object.values(settings.hooks).some(
    (groups) => Array.isArray(groups) && groups.some((group) => isAgentHubGroup(group, shim)),
  );
}

/** True when `permissions.allow` already holds `rule`. */
export function hasAllowRule(settings: unknown, rule: string): boolean {
  if (!isJsonObject(settings) || !isJsonObject(settings.permissions)) return false;
  const allow = settings.permissions.allow;
  return Array.isArray(allow) && allow.includes(rule);
}

/**
 * Appends `rule` to `permissions.allow` (creating `permissions` and `allow` when missing)
 * unless it is there already. Returns a new object; key order is kept; `added` says whether
 * this call added it.
 */
export function applyAllowRule(
  settings: JsonObject,
  rule: string,
): { settings: JsonObject; added: boolean } {
  const problem = settingsShapeProblem(settings);
  if (problem) throw new Error(problem);
  if (hasAllowRule(settings, rule)) return { settings: structuredClone(settings), added: false };
  const out: JsonObject = structuredClone(settings);
  if (!isJsonObject(out.permissions)) out.permissions = {};
  const permissions = out.permissions as JsonObject;
  if (!Array.isArray(permissions.allow)) permissions.allow = [];
  (permissions.allow as unknown[]).push(rule);
  return { settings: out, added: true };
}

/**
 * Removes every `rule` entry from `permissions.allow`; an `allow` array or `permissions`
 * object this removal emptied is deleted. Returns a new object; `removed` says whether any
 * entry went.
 */
export function stripAllowRule(
  settings: JsonObject,
  rule: string,
): { settings: JsonObject; removed: boolean } {
  const out: JsonObject = structuredClone(settings);
  const permissions = out.permissions;
  if (!isJsonObject(permissions) || !Array.isArray(permissions.allow)) {
    return { settings: out, removed: false };
  }
  const kept = permissions.allow.filter((entry) => entry !== rule);
  if (kept.length === permissions.allow.length) return { settings: out, removed: false };
  if (kept.length === 0) {
    delete permissions.allow;
    if (Object.keys(permissions).length === 0) delete out.permissions;
  } else {
    permissions.allow = kept;
  }
  return { settings: out, removed: true };
}
