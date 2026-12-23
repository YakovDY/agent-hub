/**
 * The connected providers' setup modules (FB-49 P10, AD-115): which `providers` the config
 * names (the same effective list the core builds, Claude first for a config without
 * `configVersion: 2`), and each package's `<package>/setup` module loaded dynamically. The CLI
 * never imports a plugin statically.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProviderSetup, SetupContext } from "@agent-hub/contract/provider/setup";
import { defaultPackages, explicitProviderConfig } from "@agent-hub/core/internal/config-defaults";
import { editAtomically, readState, writeAtomic } from "./atomic.ts";
import type { InstallContext, InstallPaths } from "./context.ts";

export interface LoadedSetup {
  /** The `providers` entry (the package specifier). */
  specifier: string;
  setup: ProviderSetup;
}

export interface SetupFailure {
  specifier: string;
  /** Why the module could not be used (names only). */
  message: string;
}

export interface ConnectedSetups {
  setups: LoadedSetup[];
  /** Packages whose `./setup` exists but could not be loaded. */
  failures: SetupFailure[];
  /** The parsed `config.json` (an empty object when absent or unreadable). */
  config: Record<string, unknown>;
}

/** Loads `<specifier>/setup`; tests inject their own. */
export type SetupLoader = (specifier: string) => Promise<unknown>;

/** What a loader answers for a package that has no `./setup` (not exported, or no such file). */
export const NO_SETUP = Symbol("no setup");

/**
 * Resolves `<package>/setup` first: a subpath the package does not export, or one a wildcard
 * export maps to a file that does not exist, means "no setup". Only then is it imported, and
 * any error of the import itself is a failure.
 */
export const defaultLoader: SetupLoader = async (specifier) => {
  const target = `${specifier}/setup`;
  try {
    const url = import.meta.resolve(target);
    if (url.startsWith("file:") && !existsSync(fileURLToPath(url))) return NO_SETUP;
  } catch (error) {
    if (isNotExported(error)) return NO_SETUP;
    throw error;
  }
  return import(/* @vite-ignore */ target);
};

const PACKAGE_SPECIFIER = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `config.json` as an object; `{}` when it is absent or unusable (preflight reports that). */
export function readRawConfig(paths: InstallPaths): Record<string, unknown> {
  if (!existsSync(paths.config)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(paths.config, "utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The `providers` the core would connect from `raw` (strings only). */
export function effectiveProviders(raw: Record<string, unknown>): string[] {
  const config = raw.configVersion === 2 ? raw : explicitProviderConfig(raw).config;
  const list = Array.isArray(config.providers) ? config.providers : [];
  return list.filter((entry): entry is string => typeof entry === "string");
}

/** True for the error a package without a `./setup` export gives (it has none to run). */
function isNotExported(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
  // A bundler-style loader (Vitest) words the same refusal without Node's code.
  return String((error as Error | null)?.message).includes(
    `"./setup" is not exported under the conditions`,
  );
}

function isSetupModule(value: unknown): value is ProviderSetup {
  if (!isObject(value) || typeof value.id !== "string" || value.id.length === 0) return false;
  return ["preflight", "plan", "install", "uninstallPlan", "uninstall", "diagnose"].every(
    (name) => typeof value[name] === "function",
  );
}

/**
 * The setup modules of the connected packages, in `providers` order. A path entry has none (a
 * plugin outside the repo sets itself up), a package without a `./setup` export is skipped, and
 * one whose module cannot be loaded or is not a setup is a failure the caller reports.
 */
export async function connectedSetups(
  paths: InstallPaths,
  load: SetupLoader = defaultLoader,
  /** Packages the manifest says wrote fields: loaded even when the config no longer lists them. */
  recorded: readonly string[] = [],
  /** A config to use instead of the home's `config.json` (doctor's fixture mode: the default). */
  configOverride?: Record<string, unknown>,
): Promise<ConnectedSetups> {
  const config = configOverride ?? readRawConfig(paths);
  const setups: LoadedSetup[] = [];
  const failures: SetupFailure[] = [];
  for (const specifier of new Set([...effectiveProviders(config), ...recorded])) {
    if (!PACKAGE_SPECIFIER.test(specifier)) continue;
    let mod: unknown;
    try {
      mod = await load(specifier);
    } catch (error) {
      failures.push({
        specifier,
        message: `${specifier}/setup cannot be loaded (${String((error as NodeJS.ErrnoException | null)?.code ?? "error")})`,
      });
      continue;
    }
    if (mod === NO_SETUP) {
      // A package that wrote manifest fields, or a default one (it always ships
      // one), must have a setup: a missing one (e.g. an unbuilt dist) is a failure, never a skip.
      if (recorded.includes(specifier) || defaultPackages().includes(specifier)) {
        failures.push({ specifier, message: `${specifier}/setup is missing (run npm run build)` });
      }
      continue;
    }
    const setup = isObject(mod) ? mod.default : undefined;
    if (!isSetupModule(setup)) {
      failures.push({ specifier, message: `${specifier}/setup does not export a setup module` });
      continue;
    }
    setups.push({ specifier, setup });
  }
  return { setups, failures, config };
}

/** The context one setup runs with. */
export function setupContext(
  ctx: InstallContext,
  paths: InstallPaths,
  setup: ProviderSetup,
  config: Record<string, unknown>,
  manifest: Record<string, unknown> | null,
): SetupContext {
  const effective = config.configVersion === 2 ? config : explicitProviderConfig(config).config;
  const options = isObject(effective.providerOptions)
    ? effective.providerOptions[setup.id]
    : undefined;
  return {
    env: ctx.env,
    platform: ctx.platform ?? process.platform,
    nodePath: ctx.nodePath,
    uid: ctx.uid,
    repoRoot: ctx.repoRoot,
    packagesDir: ctx.packagesDir,
    now: ctx.now,
    userHome: paths.userHome,
    stateDir: paths.stateDir,
    binDir: paths.binDir,
    backupDir: paths.backupDir,
    inputs: ctx.setupInputs?.[setup.id] ?? {},
    options: isObject(options) ? options : {},
    config,
    manifest,
    ...(ctx.ipc ? { ipc: ctx.ipc } : {}),
    ...(ctx.hostStopGraceMs !== undefined ? { agentStopGraceMs: ctx.hostStopGraceMs } : {}),
    files: {
      readState,
      editAtomically: (path, edit) => editAtomically(path, edit),
      writeAtomic,
    },
  };
}
