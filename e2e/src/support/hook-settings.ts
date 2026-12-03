/**
 * Harness hook settings (AD-36): one command hook per `events.json` entry, pointing at the
 * repo's dev shim with the dev core's home as its third argument. Passed to `claude` with
 * `--settings`; `~/.claude/settings.json` is never written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./paths.ts";

export const SHIM_PATH = join(REPO_ROOT, "packages", "hook-shim", "agent-hub-hook");
export const EVENTS_PATH = join(REPO_ROOT, "packages", "hook-shim", "events.json");

export interface EventEntry {
  event: string;
  async: boolean;
  timeoutSec: number;
  maxTimeSec: number;
  epic: string;
  requiredFields: string[];
}

export function readEvents(): EventEntry[] {
  return (JSON.parse(readFileSync(EVENTS_PATH, "utf8")) as { events: EventEntry[] }).events;
}

/** Single-quotes a word for `sh` (the hook command runs through the shell). */
export function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

export interface HookSettingsOptions {
  /** `permissions.allow` rules (e.g. `["Read", "Edit"]`). */
  allow?: string[];
  /** Another shim (tests). */
  shimPath?: string;
  /**
   * Overrides the `PermissionRequest` hook's `timeout` and the shim's `--max-time` (seconds), so
   * a hold expires early (E03 story 4, criterion 4); other events keep `events.json`.
   */
  holdSec?: number;
}

/** `{hooks, permissions?}` for `--settings`: `<shim> <Event> <maxTimeSec> <home>` per event. */
export function hookSettings(home: string, options: HookSettingsOptions = {}) {
  const shim = options.shimPath ?? SHIM_PATH;
  const hooks: Record<string, unknown[]> = {};
  for (const event of readEvents()) {
    const short = event.event === "PermissionRequest" && options.holdSec !== undefined;
    const entry = short
      ? { ...event, timeoutSec: options.holdSec as number, maxTimeSec: options.holdSec as number }
      : event;
    hooks[entry.event] = [
      {
        hooks: [
          {
            type: "command",
            command: `${shellQuote(shim)} ${entry.event} ${entry.maxTimeSec} ${shellQuote(home)}`,
            ...(entry.async ? { async: true } : {}),
            timeout: entry.timeoutSec,
          },
        ],
      },
    ];
  }
  return {
    hooks,
    ...(options.allow ? { permissions: { allow: [...options.allow] } } : {}),
  };
}
