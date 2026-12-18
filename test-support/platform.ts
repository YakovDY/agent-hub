/**
 * Shared helpers for unit tests that run on the CI matrix (macOS, Linux, Windows; FB-82 X4).
 *
 * A test (or a whole `describe`) that is really tied to one family of systems is wrapped with
 * `macOnly(reason)` or `posixOnly(reason)`. On a system outside the family it is registered as
 * skipped, and the title carries the system and the reason, so a skip is always visible in the
 * report and never silent. On the supported systems the title is unchanged and nothing is
 * weakened: the test runs exactly as before.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";

type Fn = (...args: never[]) => unknown;

export interface PlatformGate {
  /** True when the current system is inside the family. */
  readonly runs: boolean;
  describe(name: string, ...rest: [Fn] | [object, Fn]): void;
  it(name: string, ...rest: [Fn] | [object, Fn]): void;
}

/** Gate for the given systems (`process.platform` values); `platform` is injectable for tests. */
export function onlyOn(
  platforms: readonly string[],
  reason: string,
  platform: string = process.platform,
): PlatformGate {
  const runs = platforms.includes(platform);
  const title = (name: string): string =>
    runs ? name : `${name} [skipped on ${platform}: ${reason}]`;
  return {
    runs,
    describe: (name, ...rest) =>
      (describe.skipIf(!runs) as (n: string, ...r: unknown[]) => void)(title(name), ...rest),
    it: (name, ...rest) =>
      (it.skipIf(!runs) as (n: string, ...r: unknown[]) => void)(title(name), ...rest),
  };
}

/** launchd, Swttch, the macOS `ps` format and other macOS-only tools. */
export const macOnly = (reason: string): PlatformGate => onlyOn(["darwin"], reason);

/** POSIX shells and stubs, mode bits, signals: macOS and Linux (Windows has none of them). */
export const posixOnly = (reason: string): PlatformGate =>
  onlyOn(["darwin", "linux"], reason);

/**
 * A fresh short temp directory. POSIX uses `/tmp`: macOS's `os.tmpdir()` is long, and a Unix
 * socket path is limited to about 104 bytes. Windows pipes have no such limit, so it uses
 * `os.tmpdir()`.
 */
export function shortTmpDir(prefix: string): string {
  const base = process.platform === "win32" ? tmpdir() : "/tmp";
  return mkdtempSync(join(base, prefix));
}
