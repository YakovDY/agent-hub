// Usage windows: one headless haiku turn emits a `rate_limit_event`; nothing but "reply ok" is sent.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { MINUTE } from "./util.mjs";

export const PROBE_INTERVAL_MS = 10 * MINUTE;

/** `rate_limit_event` lines of a stream-json run to a raw sample, or null. */
export function parseProbeOutput(stdout) {
  for (const line of String(stdout).split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type !== "rate_limit_event") continue;
    const info = event.rate_limit_info ?? {};
    const windows = info.unifiedWindows ?? {};
    const sample = {};
    for (const name of ["five_hour", "seven_day"]) {
      const w = windows[name];
      if (w) {
        sample[name] = { utilization: w.utilization, resets_at: w.resetsAt, status: w.status };
      }
    }
    // A rejected event without `unifiedWindows` still says which window is exhausted and when it resets.
    const type = info.rateLimitType;
    if (
      info.status === "rejected" &&
      typeof info.resetsAt === "number" &&
      (type === "five_hour" || type === "seven_day") &&
      !sample[type]
    ) {
      sample[type] = { utilization: 1, resets_at: info.resetsAt, status: "rejected" };
    }
    if (sample.five_hour || sample.seven_day) return sample;
  }
  return null;
}

/** The real probe: runs `claude` in `cwd` (the state dir, never a project). */
export function claudeProbe(cwd) {
  const args = [
    "-p",
    "reply ok",
    "--model",
    "haiku",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    "1",
    "--no-session-persistence",
    "--strict-mcp-config",
  ];
  return new Promise((resolve, reject) => {
    execFile(
      "claude",
      args,
      { cwd, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (error, stdout) => {
        const sample = parseProbeOutput(stdout);
        if (sample) resolve(sample);
        else
          reject(
            new Error(
              error
                ? `claude probe failed: ${error.code ?? error.message}`
                : "no rate_limit_event in probe output",
            ),
          );
      },
    );
  });
}

/** Test hook: a probe that reads the raw sample from a JSON file (`AGENT_HUB_GUARD_USAGE_FILE`). */
export function fileProbe(file) {
  return async () => JSON.parse(readFileSync(file, "utf8"));
}

/**
 * A raw sample to what the policy uses. Resets are epoch seconds on the wire, ms here.
 * Exhausted: status `rejected` or utilization 1. Windows with a non-numeric utilization are
 * absent (unknown).
 */
export function normalizeSample(raw, sampledAt) {
  const window = (w) => {
    if (!w || typeof w.utilization !== "number") return null;
    const resetsAtMs = typeof w.resets_at === "number" ? w.resets_at * 1000 : null;
    return {
      utilization: w.utilization,
      resetsAtMs,
      status: w.status ?? null,
      exhausted: w.status === "rejected" || w.utilization >= 1,
    };
  };
  return { sampledAt, five: window(raw?.five_hour), week: window(raw?.seven_day) };
}

/** Raw (wire-shaped) form of a normalized sample, for the cache file. */
export function rawOf(sample) {
  const w = (x) =>
    x && {
      utilization: x.utilization,
      resets_at: x.resetsAtMs === null ? null : x.resetsAtMs / 1000,
      status: x.status,
    };
  return {
    sampled_at: sample.sampledAt,
    five_hour: w(sample.five) ?? undefined,
    seven_day: w(sample.week) ?? undefined,
  };
}
