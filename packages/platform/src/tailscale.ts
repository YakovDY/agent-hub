/**
 * Where the Tailscale CLI is, per OS (FB-82 X10; R47). Used by the doctor and by the core's
 * remote check, so both look in the same places.
 *
 * - macOS: `tailscale` on PATH (the Homebrew or `tailscaled` CLI), else the Standalone app's
 *   binary. Unchanged from before X10.
 * - Linux: `tailscale` on PATH, else the usual package folders. Inside WSL, also the Windows
 *   host's `tailscale.exe` (WSL appends the Windows PATH, and runs `.exe` files through interop):
 *   that CLI talks to the Tailscale of the Windows host, not to the distro.
 * - Windows: `tailscale` through PATH and PATHEXT, else the installer's folder
 *   `%ProgramFiles%\Tailscale\tailscale.exe`.
 */
import { accessSync, constants, statSync } from "node:fs";
import { release as osRelease } from "node:os";
import { delimiter, isAbsolute, join, win32 } from "node:path";
import { osKind } from "./os.ts";
import { createPaths, envValue, isAbsoluteAnyOs } from "./paths.ts";

export const TAILSCALE_MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** The Windows installer's folder as WSL sees it. */
/**
 * The environment to run the Tailscale CLI with. The macOS app's binary decides from its
 * environment whether it is the CLI or a second GUI: started by launchd with a bare environment it
 * answers "Another instance is already running" (seen 2026-12-21 when the hub moved to a bundle).
 * `TAILSCALE_BE_CLI=1` makes it the CLI; other builds ignore it.
 */
export function tailscaleEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, TAILSCALE_BE_CLI: "1" };
}

export const TAILSCALE_WSL_WINDOWS_CLI = "/mnt/c/Program Files/Tailscale/tailscale.exe";
const LINUX_FOLDERS = [
  "/usr/bin/tailscale",
  "/usr/sbin/tailscale",
  "/usr/local/bin/tailscale",
  "/snap/bin/tailscale",
];

export interface TailscaleDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  /** The macOS app binary (tests move it). */
  appPath?: string;
  isExecutable?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
  /** Kernel release; WSL names `microsoft`. */
  release?: () => string;
  /** Skip relative PATH entries (the CLI always did; the core did not). Default true. */
  absoluteOnly?: boolean;
}

function canExecute(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function canStat(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** True in a WSL distro. */
export function inWsl(deps: Pick<TailscaleDeps, "platform" | "release"> = {}): boolean {
  if (osKind(deps.platform) !== "linux") return false;
  try {
    return /microsoft/i.test((deps.release ?? osRelease)());
  } catch {
    return false;
  }
}

/** True when `bin` is the Windows host's CLI (an `.exe` found from WSL). */
export function isWindowsHostCli(bin: string): boolean {
  return /\.exe$/i.test(bin);
}

function pathDirs(env: NodeJS.ProcessEnv, absoluteOnly: boolean): string[] {
  return (envValue(env, "PATH", "linux") ?? "")
    .split(delimiter)
    .filter((dir) => dir.length > 0 && (!absoluteOnly || isAbsolute(dir)));
}

/** The CLI for this OS, or null when none runs. */
export function findTailscale(deps: TailscaleDeps = {}): string | null {
  const kind = osKind(deps.platform);
  const env = deps.env ?? process.env;
  const absoluteOnly = deps.absoluteOnly ?? true;
  const executable = deps.isExecutable ?? canExecute;
  if (kind === "win32") {
    // Only absolute PATH entries (a folder named by the current directory is never searched), and
    // only a real `.exe`: a `.cmd` shim is unwrapped to its exe by `resolveProgram`, else refused.
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path");
    const winEnv: NodeJS.ProcessEnv = { ...env };
    if (pathKey !== undefined) {
      winEnv[pathKey] = (env[pathKey] ?? "")
        .split(";")
        .filter((dir) => dir.length > 0 && (!absoluteOnly || isAbsoluteAnyOs(dir)))
        .join(";");
    }
    const paths = createPaths({
      platform: "win32",
      env: winEnv,
      ...(deps.isFile === undefined ? {} : { isFile: deps.isFile }),
    });
    const onPath = paths.resolveProgram("tailscale");
    if (onPath !== null && /\.exe$/i.test(onPath)) return onPath;
    const isFile = deps.isFile ?? canStat;
    const roots = [
      envValue(env, "ProgramFiles", "win32"),
      envValue(env, "ProgramW6432", "win32"),
      "C:\\Program Files",
      envValue(env, "ProgramFiles(x86)", "win32"),
    ].filter((root): root is string => typeof root === "string" && root.length > 0);
    for (const root of roots) {
      const candidate = win32.join(root, "Tailscale", "tailscale.exe");
      if (isFile(candidate)) return candidate;
    }
    return null;
  }
  const candidates: string[] = pathDirs(env, absoluteOnly).map((dir) => join(dir, "tailscale"));
  if (kind === "darwin") {
    candidates.push(deps.appPath ?? TAILSCALE_MAC_APP);
  } else {
    candidates.push(...LINUX_FOLDERS);
    if (inWsl(deps)) {
      candidates.push(
        ...pathDirs(env, absoluteOnly).map((dir) => join(dir, "tailscale.exe")),
        TAILSCALE_WSL_WINDOWS_CLI,
      );
    }
  }
  return candidates.find((candidate) => executable(candidate)) ?? null;
}

/** The sentence that tells a Linux user how `serve` runs without `sudo`. */
export const LINUX_OPERATOR_HINT = "sudo tailscale set --operator=$USER";
