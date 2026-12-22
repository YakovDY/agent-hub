/**
 * FB-64 D4: the real ports of `UpdateService`: the files, the detached run, the dry-run child and
 * the environment both get. Nothing here logs addresses, paths or output; codes only.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BundleLayout, bundleNodeRelative, listVersions } from "@agent-hub/platform/layout";
import { npmRegistry } from "@agent-hub/platform/npm-package";
import { fetchManifest, fetchVersion, UpdateFetchError } from "@agent-hub/platform/update-fetch";
import {
  editUpdateFile,
  isRunAlive,
  readUpdateFile,
  type UpdateRun,
} from "@agent-hub/platform/update-file";
import { startUpdateRun } from "@agent-hub/platform/update-run";
import {
  type RunRequest,
  type UpdateDeps,
  UpdateFailure,
  type UpdateSourcePort,
} from "./service.ts";

export const DRY_RUN_LIMIT_MS = 20_000;
const DRY_RUN_MAX_BYTES = 64 * 1024;

/**
 * What a child of the updater gets: the few variables the service managers and the state folder
 * need, and nothing else the core happens to hold (tokens, API keys, `CLAUDE_*`).
 */
const PASS_ON = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "TMPDIR",
  "TEMP",
  "TMP",
  "USER",
  "LOGNAME",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "AGENT_HUB_HOME",
  "AGENT_HUB_PORT_OFFSET",
  "AGENT_HUB_INSTALL_ROOT",
  "AGENT_HUB_DEV",
  // WSL: the Windows side (`wsl.exe`, the service task) is reached through these.
  "WSL_INTEROP",
  "WSL_DISTRO_NAME",
] as const;

export function updateChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of PASS_ON) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The node and the CLI of one real version folder, by real path (never through `current`). */
export function versionEntry(
  root: string,
  version: string,
  platform?: string,
): { versionDir: string; node: string; cli: string } {
  const versionDir = join(root, "versions", version);
  return {
    versionDir,
    node: join(versionDir, bundleNodeRelative(platform)),
    cli: join(versionDir, "node_modules", "@agent-hub", "cli", "bin", "agent-hub.mjs"),
  };
}

/** The platform's download, check and unpack code behind the service's port; codes only. */
export function fetchSource(installRoot: string, registry?: string): UpdateSourcePort {
  const options = { npmRegistry: npmRegistry(registry) };
  const mapped = (error: unknown): never => {
    throw new UpdateFailure(error instanceof UpdateFetchError ? error.code : "network");
  };
  return {
    fetchManifest: async (source) => (await fetchManifest(source).catch(mapped)).manifest,
    fetchBundle: async (source, manifest) => {
      await fetchVersion(source, manifest, installRoot, options).catch(mapped);
    },
  };
}

export interface BundlePorts {
  files: UpdateDeps["files"];
  bundle: UpdateDeps["bundle"];
  runAlive: UpdateDeps["runAlive"];
  startRun: UpdateDeps["startRun"];
  settingsPlan: UpdateDeps["settingsPlan"];
}

function readSettingsKey(file: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { settings?: unknown };
    return typeof raw.settings === "string" ? raw.settings : null;
  } catch {
    return null;
  }
}

export function bundlePorts(options: {
  layout: BundleLayout;
  stateDir: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
}): BundlePorts {
  const { layout, stateDir } = options;
  const childEnv = () => updateChildEnv(options.env);
  return {
    files: {
      read: () => readUpdateFile(stateDir),
      setCheckedAt: (iso) => {
        editUpdateFile(stateDir, (file) => ({ ...file, checkedAt: iso }));
      },
    },
    bundle: {
      // What the install wrote, recorded by it; a version's own fingerprint is in its bundle.json.
      installedSettings: () => readSettingsKey(join(stateDir, "install-manifest.json")),
      settingsOf: (version) =>
        readSettingsKey(join(versionEntry(layout.installRoot, version).versionDir, "bundle.json")),
      hasVersion: (version) => listVersions(layout.installRoot, options.platform).includes(version),
    },
    runAlive: (run: UpdateRun) => isRunAlive(run),
    // The platform's one function starts a run and resumes a killed one: no argument list here.
    startRun: (request: RunRequest) =>
      startUpdateRun({
        // An update runs from the NEW version (the core it replaces has to stop); going back runs
        // from the version that is running, which stays on disk until the run is done.
        runWith: request.kind === "update" ? request.to : request.from,
        installRoot: layout.installRoot,
        from: request.from,
        to: request.to,
        rollback: request.kind === "rollback",
        acceptSettings: request.acceptSettings,
        ...(request.resume === true ? { resume: true } : {}),
        env: childEnv(),
      }),
    settingsPlan(version) {
      const entry = versionEntry(layout.installRoot, version, options.platform);
      return new Promise((resolve) => {
        try {
          execFile(
            entry.node,
            [entry.cli, "install", "--dry-run"],
            {
              cwd: entry.versionDir,
              env: childEnv(),
              timeout: DRY_RUN_LIMIT_MS,
              maxBuffer: DRY_RUN_MAX_BYTES,
              windowsHide: true,
            },
            (error, stdout) => resolve(error || stdout.trim() === "" ? null : stdout.trim()),
          );
        } catch {
          resolve(null);
        }
      });
    },
  };
}
