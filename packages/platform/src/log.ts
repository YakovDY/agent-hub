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
