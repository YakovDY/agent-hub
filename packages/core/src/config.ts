import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, posix, win32 } from "node:path";
import { RemoteOrigin, UPLOAD_LIMITS } from "@agent-hub/contract";
import { parseInterfaceDir } from "@agent-hub/platform/interface-folder";
import { resolveProgram } from "@agent-hub/platform/paths";
import { z } from "zod";
import { type DefaultProvider, defaultProviders, UPDATE_SOURCE } from "./config-defaults.ts";
import { expandHome } from "./settings.ts";

const port = z.number().int().min(0).max(65535);
const ms = z.number().int().positive();

const SwttchConfig = z.object({
  enabled: z.boolean().default(true),
  /** FB-7: session hosts register as Swttch holders (needs `enabled` and a pinned Swttch). */
  holder: z.boolean().default(true),
  registryDir: z.string().min(1).default("~/.claude-code-gui/cli-registry"),
});

/** FB-62 uploads: config may lower these, never raise them above the contract's limits. */
const UploadsConfig = z.object({
  ttlHours: z.number().positive().max(UPLOAD_LIMITS.ttlHours).default(UPLOAD_LIMITS.ttlHours),
  maxTotalBytes: z
    .number()
    .int()
    .positive()
    .max(UPLOAD_LIMITS.totalBytes)
    .default(UPLOAD_LIMITS.totalBytes),
});

/** FB-64: the hub's own update; `auto: false` turns the background check and download off. */
const UpdatesConfig = z.object({
  auto: z.boolean().default(true),
  /** An address (https) or a folder holding `manifest.json`, `manifest.sig` and the bundles. */
  source: z.string().min(1).max(2048).default(UPDATE_SOURCE),
  /** FB-105: the registry of the package a release leaves out (default: npm's). */
  npmRegistry: z.string().min(1).max(2048).optional(),
});

/** FB-49 (AD-117): a provider is an absolute module path or a package name. */
const PACKAGE_SPECIFIER = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const providerSpecifier = z
  .string()
  .refine((value) => isAbsolute(value) || PACKAGE_SPECIFIER.test(value), {
    message: "must be an absolute path or a package name",
  });

/** `config.json` (arch-epic Config). Every key is optional; defaults live here. */
export const ConfigFile = z.object({
  apiPort: port.default(47800),
  hookPort: port.default(47801),
  claudeBin: z.string().min(1).optional(),
  // At start (macOS, Linux, WSL) the core adds its login shell's PATH to its own, so launched
  // agents find nvm's node, ddev, gh and the like. false keeps the service's short PATH.
  loginShellPath: z.boolean().default(true),
  pollBusyMs: ms.default(4000),
  pollIdleMs: ms.default(15000),
  pollDebounceMs: ms.default(300),
  pollMinGapMs: ms.default(1000),
  pollTimeoutMs: ms.default(4000),
  reconcilePollTimeoutMs: ms.default(2000),
  hookGraceMs: ms.default(1000),
  endTombstoneMs: ms.default(10000),
  wakeJumpMs: ms.default(30000),
  wakeTickMs: ms.default(1000),
  rosterWindowHours: z.number().positive().default(24),
  historyDays: z.number().positive().default(90),
  conversationReadDebounceMs: ms.default(300),
  conversationSafetyPollMs: ms.default(5000),
  swttch: SwttchConfig.default({
    enabled: true,
    holder: true,
    registryDir: "~/.claude-code-gui/cli-registry",
  }),
  uploads: UploadsConfig.default({
    ttlHours: UPLOAD_LIMITS.ttlHours,
    maxTotalBytes: UPLOAD_LIMITS.totalBytes,
  }),
  updates: UpdatesConfig.default({ auto: true, source: UPDATE_SOURCE }),
  // FB-106: the folder of one's own interface. Any value parses: a wrong one means none, never a
  // `ConfigError`, which would stop the core.
  interfaceDir: z.unknown().optional(),
  allowedHosts: z.array(z.string().min(1)).default([]),
  // FB-49: `2` = the explicit form (providers as written); absent = legacy (Claude lifted in).
  configVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  // FB-15/FB-49: provider plugins, absolute module paths or package names; no `~` expansion.
  providers: z.array(providerSpecifier).default([]),
  // FB-49: per-provider options by provider id, passed to the plugin as given.
  providerOptions: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  // E06 story 1: the tunnel's HTTPS origin and the forwarded-host switch (AD-71).
  remoteOrigin: RemoteOrigin.nullable().default(null),
  trustForwardedHost: z.boolean().default(true),
  // E06 story 3: content-free Web Push (AD-74).
  pushEnabled: z.boolean().default(true),
  pushTtlSec: z.number().int().min(60).max(86400).default(3600),
  pushDelayMs: z.number().int().min(0).max(60000).default(3000),
  /** Hosts a subscription endpoint may name: exact host or `*.suffix`. */
  pushEndpointHosts: z
    .array(z.string().min(1))
    .default([
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "*.notify.windows.com",
      "web.push.apple.com",
    ]),
  // E02 story 2: session hosts (AD-39, AD-41).
  maxHosts: z.number().int().min(0).default(12),
  launchTimeoutMs: ms.default(20000),
  hostCommandTimeoutMs: ms.default(5000),
  allowBypassLaunch: z.boolean().default(false),
  /** Idle stop of a host after this many minutes (0 = never); applied from E02 story 3. */
  hostIdleStopMin: z.number().int().min(0).default(60),
  /** Host entry script; default: this checkout's session host (source in dev, else built). */
  sessionHostEntry: z.string().min(1).optional(),
  // E02 story 6: artifacts (AD-45).
  /** Largest file a share records and the content routes serve (20 MiB). */
  artifactMaxBytes: z.number().int().positive().default(20971520),
  /**
   * Dev and test only: MCP servers a dev core (`AGENT_HUB_DEV=1`) hands its session hosts
   * (the SDK `mcpServers` option); ignored otherwise. The real install registers the share
   * server at user scope instead (AD-47).
   */
  devMcpServers: z.record(z.string(), z.unknown()).optional(),
  // E04 story 2: the subagent watchdog (AD-65). Silence and flag are measured from the last sign
  // of life; the ask keys are validated here and used from story 3.
  watchdogEnabled: z.boolean().default(true),
  watchdogSilentMs: ms.default(360000),
  watchdogAskMs: ms.default(360000),
  watchdogFlagMs: ms.default(540000),
  /** Must be true for `watchdogFlagMs` above `WATCHDOG_FLAG_MAX_MS` (keeps the 10 min band). */
  watchdogAllowSlowFlag: z.boolean().default(false),
  watchdogLongRunningMs: ms.default(3600000),
  /** CPU ms of a tool's processes per probe tick that count as a sign of life. */
  watchdogCpuLifeMs: z.number().int().min(1).default(50),
  watchdogAutoAsk: z.boolean().default(false),
  watchdogAskDailyCap: z.number().int().min(0).default(20),
  // E03 story 2: held PermissionRequest hooks (AD-52, AD-50).
  /** Held `PermissionRequest` connections at once; beyond it 204 and a logged `hold_refused`. */
  attentionMaxHeld: z.number().int().positive().default(200),
  /** How long an unmatched `PermissionRequest` waits for its `PreToolUse`. */
  attentionMatchWaitMs: z.number().int().positive().default(500),
  // E03 story 4: released PhpStorm prompts may be answered through the plugin route's
  // `answer_tool` (AD-56). On since story 3.6's manual acceptance passed (D1 b, 2026-12-06).
  pluginAnswerFallback: z.boolean().default(true),
});

/** 580 s plus up to 20 s of detection lag stays inside the 10 min band (AD-65). */
export const WATCHDOG_FLAG_MAX_MS = 580000;

/** Effective config: ports include `AGENT_HUB_PORT_OFFSET`, paths are absolute. */
export interface Config extends Omit<z.output<typeof ConfigFile>, "claudeBin" | "interfaceDir"> {
  /** FB-106: absolute path, or null: no interface of one's own. */
  interfaceDir: string | null;
  /** Absolute path, or the bare name `claude` to be found on `PATH`. */
  claudeBin: string;
}

export class ConfigError extends Error {
  /** Dotted key path of the failing value; `(root)` when the file itself is unusable. */
  readonly keyPath: string;
  constructor(keyPath: string, message: string) {
    super(message);
    this.name = "ConfigError";
    this.keyPath = keyPath;
  }
}

export interface LoadedConfig {
  config: Config;
  /** Keys present in the file that this version does not know (dotted paths). */
  unknownKeys: string[];
  /** FB-106: why the written `interfaceDir` means none (for the log); absent when it is fine. */
  interfaceDirProblem?: string;
}

const NESTED: Record<string, z.ZodObject> = {
  swttch: SwttchConfig,
  uploads: UploadsConfig,
  updates: UpdatesConfig,
};

function findUnknownKeys(raw: Record<string, unknown>): string[] {
  const unknown: string[] = [];
  const known = ConfigFile.shape as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in known)) {
      unknown.push(key);
      continue;
    }
    const nested = NESTED[key];
    if (nested && typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const sub of Object.keys(value)) {
        if (!(sub in nested.shape)) unknown.push(`${key}.${sub}`);
      }
    }
  }
  return unknown;
}

/**
 * Where the `claude` binary is when `config.json` does not say: `~/.local/bin/claude` (win32:
 * `claude.exe`) when it exists; on win32 else what `PATH` resolves to (an npm `claude.cmd` shim
 * is unwrapped to its exe); else the bare name.
 */
export function defaultClaudeBin(
  deps: {
    platform?: string;
    home?: string;
    exists?: (path: string) => boolean;
    resolveProgram?: (name: string) => string | null;
  } = {},
): string {
  const win = (deps.platform ?? process.platform) === "win32";
  const exists = deps.exists ?? existsSync;
  const local = (win ? win32 : posix).join(
    deps.home ?? homedir(),
    ".local",
    "bin",
    win ? "claude.exe" : "claude",
  );
  if (exists(local)) return local;
  if (!win) return "claude";
  return (deps.resolveProgram ?? ((name: string) => resolveProgram(name)))("claude") ?? "claude";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * AD-117, v2 lowering: with `configVersion: 2`, a default provider's keys found in
 * `providerOptions.<id>` are copied to the top level before parsing, so today's wiring reads them;
 * a key in both places takes the `providerOptions.<id>` value. Any other config is returned
 * unchanged. `lowered` names the id each copied key came from.
 */
function lowerProviderOptions(
  raw: Record<string, unknown>,
  defaults: readonly DefaultProvider[],
): { raw: Record<string, unknown>; lowered: Map<string, string> } {
  const lowered = new Map<string, string>();
  if (raw.configVersion !== 2) return { raw, lowered };
  const options = isPlainObject(raw.providerOptions) ? raw.providerOptions : null;
  if (!options) return { raw, lowered };
  const copy = { ...raw };
  for (const { id, legacyConfigKeys } of defaults) {
    const own = id !== null && isPlainObject(options[id]) ? options[id] : null;
    if (id === null || !own) continue;
    for (const key of legacyConfigKeys) {
      if (!Object.hasOwn(own, key)) continue;
      copy[key] = own[key];
      lowered.set(key, id);
    }
  }
  return { raw: copy, lowered };
}

/**
 * The effective `providers` and `providerOptions` (AD-117). Legacy (no `configVersion: 2`):
 * the default packages first, then the written entries, deduplicated; a default provider's legacy
 * keys the user wrote become `providerOptions.<id>` (a key also written there keeps that value).
 * v2: as written.
 */
function effectiveProviders(
  raw: Record<string, unknown>,
  file: z.output<typeof ConfigFile>,
  defaults: readonly DefaultProvider[],
): { providers: string[]; providerOptions: Record<string, Record<string, unknown>> } {
  if (file.configVersion === 2) {
    return { providers: [...new Set(file.providers)], providerOptions: file.providerOptions };
  }
  const providerOptions = { ...file.providerOptions };
  for (const { id, legacyConfigKeys } of defaults) {
    if (id === null) continue;
    const lifted: Record<string, unknown> = {};
    for (const key of legacyConfigKeys) {
      if (Object.hasOwn(raw, key)) lifted[key] = raw[key];
    }
    const merged = { ...lifted, ...(file.providerOptions[id] ?? {}) };
    if (Object.keys(merged).length > 0) providerOptions[id] = merged;
  }
  return {
    providers: [...new Set([...defaults.map((item) => item.specifier), ...file.providers])],
    providerOptions,
  };
}

/** Validates a parsed `config.json` value and applies defaults and the port offset. */
export function parseConfig(
  raw: unknown,
  portOffset: number,
  defaults: readonly DefaultProvider[] = defaultProviders(),
): LoadedConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ConfigError("(root)", "config.json must hold a JSON object");
  }
  const lowering = lowerProviderOptions(raw as Record<string, unknown>, defaults);
  const result = ConfigFile.safeParse(lowering.raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    let keyPath = issue && issue.path.length > 0 ? issue.path.join(".") : "(root)";
    // A lowered value is reported where the user wrote it.
    const first = issue?.path[0];
    const owner = typeof first === "string" ? lowering.lowered.get(first) : undefined;
    if (owner !== undefined) keyPath = `providerOptions.${owner}.${issue?.path.join(".")}`;
    throw new ConfigError(keyPath, issue?.message ?? "invalid value");
  }
  const file = result.data;
  if (file.watchdogSilentMs > file.watchdogAskMs) {
    throw new ConfigError("watchdogAskMs", "watchdogAskMs must be at least watchdogSilentMs");
  }
  if (file.watchdogAskMs >= file.watchdogFlagMs) {
    throw new ConfigError("watchdogFlagMs", "watchdogFlagMs must be greater than watchdogAskMs");
  }
  if (file.watchdogFlagMs > WATCHDOG_FLAG_MAX_MS && !file.watchdogAllowSlowFlag) {
    throw new ConfigError(
      "watchdogFlagMs",
      `watchdogFlagMs above ${WATCHDOG_FLAG_MAX_MS} needs watchdogAllowSlowFlag true`,
    );
  }
  const apiPort = file.apiPort === 0 ? 0 : file.apiPort + portOffset;
  const hookPort = file.hookPort === 0 ? 0 : file.hookPort + portOffset;
  if (apiPort > 65535) throw new ConfigError("apiPort", "port plus AGENT_HUB_PORT_OFFSET > 65535");
  if (hookPort > 65535) {
    throw new ConfigError("hookPort", "port plus AGENT_HUB_PORT_OFFSET > 65535");
  }
  const { providers, providerOptions } = effectiveProviders(
    raw as Record<string, unknown>,
    file,
    defaults,
  );
  const own = parseInterfaceDir(file.interfaceDir);
  return {
    config: {
      ...file,
      interfaceDir: own.dir,
      providers,
      providerOptions,
      apiPort,
      hookPort,
      claudeBin: file.claudeBin ? expandHome(file.claudeBin) : defaultClaudeBin(),
      ...(file.sessionHostEntry ? { sessionHostEntry: expandHome(file.sessionHostEntry) } : {}),
      swttch: { ...file.swttch, registryDir: expandHome(file.swttch.registryDir) },
    },
    unknownKeys: findUnknownKeys(raw as Record<string, unknown>),
    ...(own.problem === null ? {} : { interfaceDirProblem: own.problem }),
  };
}

/** Reads `config.json`; a missing file means all defaults. Throws `ConfigError`. */
export function loadConfig(path: string, portOffset: number): LoadedConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseConfig({}, portOffset);
    throw new ConfigError(
      "(root)",
      `cannot read config.json (${String((error as NodeJS.ErrnoException).code)})`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError("(root)", "config.json is not valid JSON");
  }
  return parseConfig(raw, portOffset);
}
