/**
 * Claude's doctor sources (story 1.11; moved here by FB-49 P10): `claude --version`,
 * `claude agents --json`, the baseline files and Claude's install facts. The raw
 * `agents --json` output lists every session on the Mac: it stays in memory and is dropped once
 * its key names and `kind`/`status` values are taken. `settings.json` is read only when
 * Claude's part of `install-manifest.json` is valid (an installed home).
 */
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SetupContext } from "@agent-hub/contract/provider/setup";
import { compareVersions } from "@agent-hub/platform/release-manifest";
import {
  type AgentsRead,
  blockProblems,
  type CanUseToolRead,
  type ConversationRead,
  type EventFields,
  holdProblems,
  type InstallFacts,
  parseVersion,
  rowCensusOf,
  type SupportedVersions,
  type VersionRange,
} from "./checks.ts";
import { HOOKS_OFF, hookForm } from "./hook-form.ts";
import { type ClaudePaths, claudeInputs, mcpEnv } from "./inputs.ts";
import { mcpGet, SHARE_ALLOW_RULE } from "./mcp.ts";
import { type EventEntry, hasAllowRule } from "./settings-block.ts";

/** `agents --json` stdout above this is not read (the poller's bound). */
const AGENTS_MAX_BUFFER = 16 * 1024 * 1024;

/** The baseline could not be read: doctor itself cannot run (exit 2). */
export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineError";
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function rangeOf(value: unknown, name: string): VersionRange {
  const r = value as Record<string, unknown> | null;
  if (
    !r ||
    typeof r.minimum !== "string" ||
    typeof r.testedUpTo !== "string" ||
    !isStringList(r.knownBad) ||
    parseVersion(r.minimum) === null ||
    parseVersion(r.testedUpTo) === null
  ) {
    throw new BaselineError(
      `supported-versions.json ${name} must hold minimum, testedUpTo and knownBad`,
    );
  }
  return { minimum: r.minimum, testedUpTo: r.testedUpTo, knownBad: r.knownBad };
}

/** `supported-versions.json`: `{"claude": {minimum, testedUpTo, knownBad}, "swttch": {...}, "sdk": {...}}`. */
export function readSupportedVersions(path: string): SupportedVersions {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new BaselineError("supported-versions.json cannot be read");
  }
  const value = (raw ?? {}) as Record<string, unknown>;
  return {
    claude: rangeOf(value.claude, "claude"),
    swttch: rangeOf(value.swttch, "swttch"),
    sdk: rangeOf(value.sdk, "sdk"),
  };
}

/** The installed Agent SDK's version from its `package.json`, or null when unreadable. */
export function readSdkVersion(packagePath: string): string | null {
  try {
    const version = (JSON.parse(readFileSync(packagePath, "utf8")) as { version?: unknown })
      .version;
    return typeof version === "string" && /^[\x20-\x7e]{1,32}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * The messages of a recorded conversation (`session.json`: `messages` and the subagent traces'
 * `messages`), or the problem. Only the message list is kept.
 */
export function conversationReadOf(raw: unknown): ConversationRead {
  const value = raw as { messages?: unknown; subagents?: unknown } | null;
  if (value === null || typeof value !== "object" || !Array.isArray(value.messages)) {
    return { ok: false, problem: "session.json holds no messages list" };
  }
  const messages: unknown[] = [...value.messages];
  if (Array.isArray(value.subagents)) {
    for (const trace of value.subagents) {
      const list = (trace as { messages?: unknown } | null)?.messages;
      if (Array.isArray(list)) messages.push(...list);
    }
  }
  return { ok: true, messages };
}

/**
 * The recording folder for `claude`: its own, else the newest recorded version that is not newer
 * than it. `fallback` is the version used when it is not the installed one.
 */
export function findFixtureDir(
  fixturesDir: string,
  claude: string | null,
  file: string,
): { dir: string; fallback?: string } | null {
  if (claude === null || !/^[0-9A-Za-z.+-]{1,40}$/.test(claude)) return null;
  if (existsSync(join(fixturesDir, `claude-${claude}`, file))) {
    return { dir: join(fixturesDir, `claude-${claude}`) };
  }
  let best: string | null = null;
  try {
    for (const name of readdirSync(fixturesDir)) {
      const version = /^claude-(\d+\.\d+\.\d+)$/.exec(name)?.[1];
      if (version === undefined || !existsSync(join(fixturesDir, name, file))) continue;
      if (
        compareVersions(version, claude) <= 0 &&
        (best === null || compareVersions(version, best) > 0)
      ) {
        best = version;
      }
    }
  } catch {
    return null;
  }
  return best === null ? null : { dir: join(fixturesDir, `claude-${best}`), fallback: best };
}

/**
 * The recorded conversation of the installed Claude version (`<fixturesDir>/claude-<v>/
 * conversation/session.json`), or null when none was recorded for it.
 */
export function readRecordedConversation(
  fixturesDir: string,
  claude: string | null,
): ConversationRead | null {
  const found = findFixtureDir(fixturesDir, claude, join("conversation", "session.json"));
  if (found === null) return null;
  const path = join(found.dir, "conversation", "session.json");
  try {
    const read = conversationReadOf(JSON.parse(readFileSync(path, "utf8")));
    return read.ok && found.fallback !== undefined
      ? { ...read, fixtureVersion: found.fallback }
      : read;
  } catch {
    return { ok: false, problem: "the recorded session.json is not valid JSON" };
  }
}

/**
 * The key names of each request of a `can-use-tool.json` (`{claudeVersion, recordedBy,
 * requests: [{<key>: "<redacted>"}]}`); names only, values are never read.
 */
export function canUseToolReadOf(raw: unknown): CanUseToolRead {
  const requests = (raw as { requests?: unknown } | null)?.requests;
  if (!Array.isArray(requests)) {
    return { ok: false, problem: "can-use-tool.json has no requests list" };
  }
  const keySets: string[][] = [];
  for (const request of requests) {
    if (typeof request !== "object" || request === null || Array.isArray(request)) {
      return { ok: false, problem: "can-use-tool.json has a request that is not an object" };
    }
    keySets.push(
      Object.keys(request)
        .filter((key) => key.length > 0 && key.length <= 64)
        .sort(),
    );
  }
  return { ok: true, keySets };
}

/**
 * The recorded `can_use_tool` requests of the installed Claude version
 * (`<fixturesDir>/claude-<v>/can-use-tool.json`), or null when none was recorded for it.
 */
export function readRecordedCanUseTool(
  fixturesDir: string,
  claude: string | null,
): CanUseToolRead | null {
  const found = findFixtureDir(fixturesDir, claude, "can-use-tool.json");
  if (found === null) return null;
  const path = join(found.dir, "can-use-tool.json");
  try {
    const read = canUseToolReadOf(JSON.parse(readFileSync(path, "utf8")));
    return read.ok && found.fallback !== undefined
      ? { ...read, fixtureVersion: found.fallback }
      : read;
  } catch {
    return { ok: false, problem: "the recorded can-use-tool.json is not valid JSON" };
  }
}

/** `events.json` entries with their `requiredFields` and the epic that added the event. */
export function readEventFields(path: string): EventFields[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const events = (raw as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) throw new BaselineError("events.json has no events list");
  return events.map((entry: unknown) => {
    const e = entry as Record<string, unknown> | null;
    if (!e || typeof e.event !== "string" || !isStringList(e.requiredFields)) {
      throw new BaselineError("events.json has an entry without event or requiredFields");
    }
    return {
      event: e.event,
      requiredFields: e.requiredFields,
      ...(typeof e.epic === "string" ? { epic: e.epic } : {}),
    };
  });
}

function run(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: true; stdout: string } | { ok: false; code: string }> {
  return new Promise((done) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: AGENTS_MAX_BUFFER, windowsHide: true, shell: false },
      (error, stdout) => {
        if (!error) {
          done({ ok: true, stdout: String(stdout) });
          return;
        }
        const failure = error as NodeJS.ErrnoException & { killed?: boolean };
        done({ ok: false, code: failure.killed ? "timeout" : String(failure.code ?? "error") });
      },
    );
  });
}

/** `claudeBin --version` → `2.1.333`, or null. */
export async function claudeVersion(claudeBin: string | null): Promise<string | null> {
  if (claudeBin === null) return null;
  const result = await run(claudeBin, ["--version"], 5000);
  return result.ok ? parseVersion(result.stdout) : null;
}

/** Key sets and enum values of the items of `agents --json` stdout, or its problem. */
export function agentsReadOf(stdout: string): AgentsRead {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { ok: false, problem: "agents --json output is not JSON" };
  }
  if (!Array.isArray(raw)) return { ok: false, problem: "agents --json output is not an array" };
  return { ok: true, census: rowCensusOf(raw) };
}

/** One `claudeBin agents --json`; only names and enum values leave this function. */
export async function readAgents(claudeBin: string | null): Promise<AgentsRead> {
  if (claudeBin === null) return { ok: false, problem: "claude not found (set claudeBin)" };
  const result = await run(claudeBin, ["agents", "--json"], 10_000);
  if (!result.ok) return { ok: false, problem: `claude agents --json failed (${result.code})` };
  return agentsReadOf(result.stdout);
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Claude's part of the manifest (the flat keys install records); null when it is not valid. */
export interface ClaudeManifest {
  preSha256: string | null;
  postSha256: string;
  backupPath: string | null;
  settingsWasAbsent: boolean;
  /** True when install created `~/.claude` (uninstall removes it again if empty). */
  claudeDirCreated: boolean;
  events: string[];
  /** E02 story 6: install ran `claude mcp add --scope user agent-hub` (uninstall removes it). */
  mcpServerAdded: boolean;
  /** E02 story 6: install added the share tool's allow rule (uninstall strips it). */
  allowRuleAdded: boolean;
  /** The `claude` binary install used (uninstall runs `mcp remove` with it); null if none. */
  claudeBin: string | null;
}

const isStringOrNull = (value: unknown) => value === null || typeof value === "string";

/** Claude's keys of the flat manifest, or null when one the restore needs is missing or odd. */
export function claudeManifestOf(raw: Record<string, unknown> | null): ClaudeManifest | null {
  const m = raw;
  if (
    m === null ||
    !isStringOrNull(m.preSha256) ||
    typeof m.postSha256 !== "string" ||
    !isStringOrNull(m.backupPath) ||
    typeof m.settingsWasAbsent !== "boolean" ||
    !Array.isArray(m.events)
  ) {
    return null;
  }
  return {
    preSha256: m.preSha256 as string | null,
    postSha256: m.postSha256,
    backupPath: m.backupPath as string | null,
    settingsWasAbsent: m.settingsWasAbsent,
    claudeDirCreated: m.claudeDirCreated === true,
    events: m.events.filter((e): e is string => typeof e === "string"),
    // Manifests written before E02 story 6 lack these: nothing was added then.
    mcpServerAdded: m.mcpServerAdded === true,
    allowRuleAdded: m.allowRuleAdded === true,
    claudeBin: typeof m.claudeBin === "string" && m.claudeBin.length > 0 ? m.claudeBin : null,
  };
}

/** True when both files can be read and their bytes differ. */
function differs(installed: string, source: string): boolean {
  try {
    return !readFileSync(installed).equals(readFileSync(source));
  } catch {
    return false;
  }
}

/** True when the running (or last) core said that it takes no hooks. */
function hooksOff(stateDir: string): boolean {
  try {
    return readFileSync(join(stateDir, "hook.url"), "utf8").trim() === HOOKS_OFF;
  } catch {
    return false;
  }
}

/**
 * Claude's install facts, or null when its part of the manifest is missing or invalid: then
 * `settings.json` is never opened.
 */
export async function readInstallFacts(
  ctx: SetupContext,
  paths: ClaudePaths,
  claudeBin: string | null,
  events: readonly EventEntry[],
): Promise<InstallFacts | null> {
  const manifest = claudeManifestOf(ctx.manifest);
  if (manifest === null) return null;
  const form = hookForm({ platform: ctx.platform, nodePath: ctx.nodePath });
  let problems: string[];
  let hold: string[];
  let allowRulePresent: boolean | null = null;
  try {
    const settings: unknown = JSON.parse(readFileSync(paths.settings, "utf8"));
    problems = blockProblems(settings, events, paths.shim, ctx.stateDir, form);
    hold = holdProblems(settings, events);
    allowRulePresent = hasAllowRule(settings, SHARE_ALLOW_RULE);
  } catch {
    problems = ["settings.json cannot be read"];
    hold = ["settings.json cannot be read"];
  }
  const bin = manifest.claudeBin ?? claudeBin;
  const serverState =
    manifest.mcpServerAdded && bin !== null ? await mcpGet(mcpEnv(ctx), bin) : null;
  return {
    blockProblems: problems,
    holdProblems: hold,
    shimExecutable: form.kind === "node" ? isFile(paths.nodeShim) : isExecutable(paths.shim),
    ...(form.kind === "node" ? { shimIsNodeScript: true } : {}),
    ...(differs(
      form.kind === "node" ? paths.nodeShim : paths.shim,
      form.kind === "node" ? claudeInputs(ctx).nodeShimSource : claudeInputs(ctx).shimSource,
    )
      ? { shimStale: true }
      : {}),
    ...(hooksOff(ctx.stateDir) ? { hooksOff: true } : {}),
    mcp: {
      serverExpected: manifest.mcpServerAdded,
      allowRuleExpected: manifest.allowRuleAdded,
      serverState,
      allowRulePresent,
    },
  };
}
