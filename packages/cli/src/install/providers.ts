/**
 * The connected providers' setup modules (FB-49 P10, AD-115): which `providers` the config
 * names (the same effective list the core builds, Claude first for a config without
 * `configVersion: 2`), and each package's `<package>/setup` module loaded dynamically. The CLI
 * never imports a plugin statically.
 */
import { existsSync, readFileSync } from "node:fs";
import type { ProviderSetup, SetupContext } from "@agent-hub/contract/provider/setup";
import { explicitProviderConfig } from "@agent-hub/core/internal/config-defaults";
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

const defaultLoader: SetupLoader = (specifier) => import(/* @vite-ignore */ `${specifier}/setup`);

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
function isNoSetup(error: unknown, specifier: string): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = String((error as Error | null)?.message).replaceAll("\\", "/");
  if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
  // A bundler-style loader (Vitest) words the same refusal without Node's code.
  if (message.includes(`"./setup" is not exported under the conditions`)) return true;
  if (code !== "ERR_MODULE_NOT_FOUND") return false;
  // "Cannot find module '<pkg dir>/setup'", not "Cannot find package" (the package itself is
  // missing) and not a module the setup itself imports.
  return message.startsWith("Cannot find module") && message.includes(`${specifier}/setup`);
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
): Promise<ConnectedSetups> {
  const config = readRawConfig(paths);
  const setups: LoadedSetup[] = [];
  const failures: SetupFailure[] = [];
  for (const specifier of effectiveProviders(config)) {
    if (!PACKAGE_SPECIFIER.test(specifier)) continue;
    let mod: unknown;
    try {
      mod = await load(specifier);
    } catch (error) {
      if (isNoSetup(error, specifier)) continue;
      failures.push({
        specifier,
        message: `${specifier}/setup cannot be loaded (${String((error as NodeJS.ErrnoException | null)?.code ?? "error")})`,
      });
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
  const options = isObject(config.providerOptions) ? config.providerOptions[setup.id] : undefined;
  return {
    env: ctx.env,
    platform: ctx.platform ?? process.platform,
    nodePath: ctx.nodePath,
    uid: ctx.uid,
    repoRoot: ctx.repoRoot,
    now: ctx.now,
    userHome: paths.userHome,
    stateDir: paths.stateDir,
    binDir: paths.binDir,
    backupDir: paths.backupDir,
    inputs: ctx.setupInputs?.[setup.id] ?? {},
    options: isObject(options) ? options : {},
    config,
    manifest,
    files: {
      readState,
      editAtomically: (path, edit) => editAtomically(path, edit),
      writeAtomic,
    },
  };
}
