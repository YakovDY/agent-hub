/**
 * The host's log: `<logDir>/host-<sessionId>-YYYY-MM-DD.jsonl` (UTC date), one JSON line per
 * event. Fields hold ids, states, codes and durations only: never message text, tool input,
 * env values or paths of user files (C9).
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export type HostLogFields = Record<string, string | number | boolean | null | undefined>;

export interface HostLog {
  info(event: string, fields?: HostLogFields): void;
  warn(event: string, fields?: HostLogFields): void;
  error(event: string, fields?: HostLogFields): void;
}

export function hostLogFileName(sessionId: string, at: number): string {
  return `host-${sessionId}-${new Date(at).toISOString().slice(0, 10)}.jsonl`;
}

/** A logger writing to `logDir` (null: stderr only, for a spec that could not be read). */
export function createHostLog(
  logDir: string | null,
  sessionId: string,
  now: () => number = Date.now,
): HostLog {
  let dir = logDir;
  const write = (level: string, event: string, fields?: HostLogFields) => {
    const at = now();
    const line = `${JSON.stringify({ at: new Date(at).toISOString(), level, event, ...fields })}\n`;
    if (dir !== null) {
      try {
        appendFileSync(join(dir, hostLogFileName(sessionId, at)), line, { mode: 0o600 });
        return;
      } catch {
        dir = null;
      }
    }
    if (level !== "info") process.stderr.write(line);
  };
  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}
