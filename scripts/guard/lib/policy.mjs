// Pure decisions: stop conditions, the check verdict, whether usage allows a wake.
import { formatLocal, formatPercent, MINUTE } from "./util.mjs";

export const UNKNOWN_USAGE_MAX_MS = 30 * MINUTE;

/** A weekly limit that resets before the deadline is a pause, unless a weekly cap was asked for. */
function weekStops(week, cfg, nowMs) {
  if (!week.exhausted) return false;
  const pauses =
    cfg.weeklyCap == null &&
    cfg.until != null &&
    week.resetsAtMs !== null &&
    week.resetsAtMs > nowMs &&
    week.resetsAtMs < cfg.until;
  return !pauses;
}

export function maxWakesReached(cfg, wakes) {
  return cfg.maxWakes != null && wakes >= cfg.maxWakes;
}

/** The first stop condition that holds, or null. `stopWhenHit` is `{index, command}` or null. */
export function evaluateStops({ nowMs, cfg, sample, manual = false, stopWhenHit = null }) {
  if (manual) return { code: "manual", reason: "stop requested by the user" };
  if (cfg.until != null && nowMs >= cfg.until) {
    return { code: "deadline", reason: `deadline ${formatLocal(cfg.until)} reached` };
  }
  // `--max-wakes` is not here: it blocks wake N+1 (see `maxWakesReached`), it does not end the run.
  const { five, week } = sample ?? {};
  const current = (w) => w && (w.resetsAtMs === null || w.resetsAtMs > nowMs);
  // A weekly sample whose reset has passed is stale; the loop probes again before deciding.
  if (week && current(week)) {
    if (weekStops(week, cfg, nowMs))
      return { code: "weekly_exhausted", reason: "weekly limit exhausted" };
    if (cfg.weeklyCap != null && week.utilization >= cfg.weeklyCap) {
      return {
        code: "weekly_cap",
        reason: `weekly usage ${formatPercent(week.utilization)} reached the cap ${formatPercent(cfg.weeklyCap)}`,
      };
    }
  }
  if (five && current(five) && cfg.until != null && five.resetsAtMs !== null) {
    if (five.exhausted && five.resetsAtMs > cfg.until) {
      return {
        code: "limit_after_deadline",
        reason: `five-hour limit exhausted until ${formatLocal(five.resetsAtMs)}, after the deadline`,
      };
    }
    if (
      cfg.sessionFloor != null &&
      !five.exhausted &&
      five.resetsAtMs > cfg.until &&
      1 - five.utilization <= cfg.sessionFloor
    ) {
      return {
        code: "session_floor",
        reason: `five-hour budget at ${formatPercent(1 - five.utilization)} left (floor ${formatPercent(cfg.sessionFloor)}) and it resets after the deadline`,
      };
    }
  }
  if (stopWhenHit) {
    return { code: "stop_when", reason: `stop condition met: ${stopWhenHit.command}` };
  }
  return null;
}

/** Whether usage allows waking now. Unknown never counts as permission. */
export function usageAllowsWake({ sample, nowMs, cfg }) {
  if (!sample) return { ok: false, why: "usage_unknown" };
  if (nowMs - sample.sampledAt > UNKNOWN_USAGE_MAX_MS)
    return { ok: false, why: "usage_unknown_30m" };
  if (!sample.five) return { ok: false, why: "usage_incomplete" };
  if (cfg.weeklyCap != null && !sample.week) return { ok: false, why: "usage_incomplete" };
  for (const w of [sample.five, sample.week]) {
    if (w?.exhausted && (w.resetsAtMs === null || w.resetsAtMs > nowMs)) {
      return { ok: false, why: "limit_exhausted" };
    }
  }
  return { ok: true, why: "ok" };
}

/** CONTINUE / PAUSE / STOP for the `check` command and the state file. */
export function verdictOf({ nowMs, cfg, sample, manual, stopWhenHit }) {
  const stop = evaluateStops({ nowMs, cfg, sample, manual, stopWhenHit });
  if (stop) return { verdict: "STOP", ...stop };
  const five = sample?.five;
  for (const [name, w] of [
    ["five-hour", five],
    ["weekly", sample?.week],
  ]) {
    if (w?.exhausted && w.resetsAtMs !== null && w.resetsAtMs > nowMs) {
      return {
        verdict: "PAUSE",
        code: "limit_exhausted",
        reason: `${name} limit exhausted until ${formatLocal(w.resetsAtMs)}`,
      };
    }
  }
  // With a weekly cap or a floor, an old or missing sample cannot show that the run is within them.
  if (
    (cfg.weeklyCap != null || cfg.sessionFloor != null) &&
    (!sample || nowMs - sample.sampledAt > UNKNOWN_USAGE_MAX_MS)
  ) {
    return {
      verdict: "PAUSE",
      code: "usage_unknown",
      reason:
        "usage has been unknown for over 30 minutes and cannot be refreshed; the weekly cap or floor cannot be checked",
    };
  }
  if (!sample)
    return {
      verdict: "CONTINUE",
      code: "usage_unknown",
      reason: "usage unknown; stop conditions that need no usage only",
    };
  const parts = [];
  if (five)
    parts.push(
      `five-hour ${formatPercent(1 - five.utilization)} left, resets ${formatLocal(five.resetsAtMs)}`,
    );
  if (sample.week) parts.push(`weekly used ${formatPercent(sample.week.utilization)}`);
  if (cfg.until != null) parts.push(`deadline ${formatLocal(cfg.until)}`);
  return { verdict: "CONTINUE", code: "ok", reason: parts.join("; ") || "no stop condition holds" };
}

/** The active stop conditions as short phrases (for the wake text and `status`). */
export function describeConditions(cfg) {
  const out = [];
  if (cfg.until != null) out.push(`deadline ${formatLocal(cfg.until)}`);
  if (cfg.weeklyCap != null) out.push(`weekly usage cap ${formatPercent(cfg.weeklyCap)}`);
  if (cfg.sessionFloor != null)
    out.push(
      `five-hour floor ${formatPercent(cfg.sessionFloor)} when it resets after the deadline`,
    );
  if (cfg.maxWakes != null) out.push(`at most ${cfg.maxWakes} wakes`);
  for (const cmd of cfg.stopWhen ?? []) out.push(`stop when \`${cmd}\` exits 0`);
  out.push("weekly limit exhausted");
  return out;
}
