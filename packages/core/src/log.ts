import { appendFileSync } from "node:fs";
import { join } from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * Log fields hold ids, states, codes and numbers only: never session content (C11, AD-18).
 */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** Writes one line to stderr only (no file), for exits that must not touch the home. */
  stderrOnly(level: LogLevel, event: string, fields?: LogFields): void;
}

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
