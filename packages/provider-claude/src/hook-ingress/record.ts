/**
 * Dev record mode (AD-36, criterion 13): with `AGENT_HUB_DEV=1` and
 * `AGENT_HUB_HOOK_RECORD_DIR`, every admitted hook is appended to `<dir>/hooks.jsonl` as
 * `{at, payload}`, where `payload` keeps the whitelisted values and holds `"<redacted>"` for
 * every other top-level value. `e2e/src/record-fixtures.ts` turns it into fixtures.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "@agent-hub/core/internal/log";
import type { RecordedValue } from "./meta.ts";

export interface HookRecorder {
  write(at: number, payload: Record<string, RecordedValue>): void;
}

export const RECORD_FILE = "hooks.jsonl";

export function createHookRecorder(dir: string, log?: Logger): HookRecorder {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, RECORD_FILE);
  return {
    write(at, payload) {
      try {
        appendFileSync(path, `${JSON.stringify({ at, payload })}\n`, { mode: 0o600 });
      } catch (error) {
        log?.warn("hook_record_failed", {
          code: String((error as { code?: unknown }).code ?? "unknown"),
        });
      }
    },
  };
}
