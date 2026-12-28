import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { RemoteOrigin, UPLOAD_LIMITS } from "@agent-hub/contract";
import { parseInterfaceDir } from "@agent-hub/platform/interface-folder";
import { z } from "zod";
import { type DefaultProvider, defaultProviders, UPDATE_SOURCE } from "./config-defaults.ts";
import { declaredProviders } from "./providers/runtime/resolve.ts";

const port = z.number().int().min(0).max(65535);
const ms = z.number().int().positive();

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
  /** FB-108: a downloaded version installs itself while nobody uses the hub. */
  autoInstall: z.boolean().default(false),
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
  // At start (macOS, Linux, WSL) the core adds its login shell's PATH to its own, so launched
  // agents find nvm's node, ddev, gh and the like. false keeps the service's short PATH.
  loginShellPath: z.boolean().default(true),
  wakeJumpMs: ms.default(30000),
  wakeTickMs: ms.default(1000),
  rosterWindowHours: z.number().positive().default(24),
  historyDays: z.number().positive().default(90),
  conversationReadDebounceMs: ms.default(300),
  conversationSafetyPollMs: ms.default(5000),
  uploads: UploadsConfig.default({
    ttlHours: UPLOAD_LIMITS.ttlHours,
    maxTotalBytes: UPLOAD_LIMITS.totalBytes,
  }),
  updates: UpdatesConfig.default({ auto: true, autoInstall: false, source: UPDATE_SOURCE }),
  // FB-106: the folder of one's own interface. Any value parses: a wrong one means none, never a
  // `ConfigError`, which would stop the core.
  interfaceDir: z.unknown().optional(),
  // FB-126: the computer's name; a wrong value means none (`cleanDeviceName`).
  deviceName: z.unknown().optional(),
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
  // E02 story 6: artifacts (AD-45).
  /** Largest file a share records and the content routes serve (20 MiB). */
  artifactMaxBytes: z.number().int().positive().default(20971520),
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
});

/** 580 s plus up to 20 s of detection lag stays inside the 10 min band (AD-65). */
export const WATCHDOG_FLAG_MAX_MS = 580000;

/** Effective config: `apiPort` includes `AGENT_HUB_PORT_OFFSET`, paths are absolute. */
export interface Config extends Omit<z.output<typeof ConfigFile>, "interfaceDir"> {
  /** FB-106: absolute path, or null: no interface of one's own. */
  interfaceDir: string | null;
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
  /** `providerOptions` as the file has it, before any top-level key is lifted into it. */
  writtenOptions: Record<string, Record<string, unknown>>;
  /** FB-106: why the written `interfaceDir` means none (for the log); absent when it is fine. */
  interfaceDirProblem?: string;
}

const NESTED: Record<string, z.ZodObject> = {
  uploads: UploadsConfig,
  updates: UpdatesConfig,
};

/** `lifted`: the top-level keys the connected packages take as their options. */
function findUnknownKeys(raw: Record<string, unknown>, lifted: ReadonlySet<string>): string[] {
  const unknown: string[] = [];
  const known = ConfigFile.shape as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in known)) {
      if (!lifted.has(key)) unknown.push(key);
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
 * The effective `providers` and `providerOptions` (AD-117). Legacy (no `configVersion: 2`): the
 * default packages first, then the written entries, deduplicated; v2: as written. In both, the
 * top-level keys a connected package names in `legacyConfigKeys` are lifted into
 * `providerOptions.<id>`; a key also written there keeps that value. A key of the core's own
 * schema is never lifted. `lifted` holds every key the connected packages name.
 */
function effectiveProviders(
  raw: Record<string, unknown>,
  file: z.output<typeof ConfigFile>,
  defaults: readonly DefaultProvider[],
): {
  providers: string[];
  providerOptions: Record<string, Record<string, unknown>>;
  lifted: Set<string>;
} {
  const first = file.configVersion === 2 ? [] : defaults.map((item) => item.specifier);
  const providers = [...new Set([...first, ...file.providers])];
  const providerOptions = { ...file.providerOptions };
  const names = new Set<string>();
  for (const specifier of providers) {
    const known = defaults.find((item) => item.specifier === specifier);
    const meta = known ? null : declaredProviders([specifier])[0]?.meta;
    const id = known ? known.id : (meta?.id ?? null);
    const keys = (known ? known.legacyConfigKeys : (meta?.legacyConfigKeys ?? [])).filter(
      (key) => !Object.hasOwn(ConfigFile.shape, key),
    );
    for (const key of keys) names.add(key);
    if (id === null) continue;
    const top: Record<string, unknown> = {};
    for (const key of keys) if (Object.hasOwn(raw, key)) top[key] = raw[key];
    // Over what an earlier entry of the same id lifted, never instead of it.
    const merged = { ...top, ...(providerOptions[id] ?? {}) };
    if (Object.keys(merged).length > 0) providerOptions[id] = merged;
  }
  return { providers, providerOptions, lifted: names };
}

/**
 * Where the user wrote the value of a plugin's option `key` (dotted): under
 * `providerOptions.<id>`, or at the top level (also the place of a default).
 */
export function optionKeyPath(
  written: LoadedConfig["writtenOptions"],
  id: string,
  key: string,
): string {
  const first = key.split(".")[0] ?? "";
  return Object.hasOwn(written[id] ?? {}, first) ? `providerOptions.${id}.${key}` : key;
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
  const result = ConfigFile.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const keyPath = issue && issue.path.length > 0 ? issue.path.join(".") : "(root)";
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
  if (apiPort > 65535) throw new ConfigError("apiPort", "port plus AGENT_HUB_PORT_OFFSET > 65535");
  const { providers, providerOptions, lifted } = effectiveProviders(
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
    },
    unknownKeys: findUnknownKeys(raw as Record<string, unknown>, lifted),
    writtenOptions: file.providerOptions,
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
