import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { LogFields, Logger, LogLevel } from "@agent-hub/platform/log";

export type { LogFields, Logger, LogLevel };

export interface LoggerOptions {
  /** `logs/` dir; `null` means no file (lines at warn and error go to stderr). */
  dir: string | null;
  now?: () => number;
  /** Mirror every line to stderr (dev). */
  mirrorToStderr?: boolean;
  stderr?: (line: string) => void;
}

/** `core-YYYY-MM-DD.jsonl` for the UTC date of `at` (switches at UTC midnight). */
export function logFileName(at: number): string {
  return `core-${new Date(at).toISOString().slice(0, 10)}.jsonl`;
}

export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? Date.now;
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(line));
  let dir = options.dir;

  function format(level: LogLevel, event: string, fields: LogFields | undefined, at: number) {
    return `${JSON.stringify({ at: new Date(at).toISOString(), level, event, ...fields })}\n`;
  }

  function write(level: LogLevel, event: string, fields?: LogFields): void {
    const at = now();
    const line = format(level, event, fields, at);
    if (dir !== null) {
      try {
        appendFileSync(join(dir, logFileName(at)), line, { mode: 0o600 });
      } catch {
        // The logs dir is gone or unwritable: fall back to stderr from now on.
        dir = null;
      }
    }
    if (options.mirrorToStderr || (dir === null && (level === "warn" || level === "error"))) {
      stderr(line);
    }
  }

  return {
    debug: (event, fields) => write("debug", event, fields),
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
    stderrOnly: (level, event, fields) => stderr(format(level, event, fields, now())),
  };
}
