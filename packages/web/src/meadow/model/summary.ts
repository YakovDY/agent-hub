import type { MainAnim } from "../art/frames.ts";

/** Counts by status shown to assistive tools (AD-97). */
export interface SummaryCounts {
  total: number;
  working: number;
  waiting: number;
  idle: number;
  asleep: number;
  stuck: number;
}

export const SUMMARY_INTERVAL_MS = 5000;

/** Counts the slimes by the status of the animation they show; `end` counts as idle. */
export function summarise(anims: Iterable<MainAnim>): SummaryCounts {
  const c: SummaryCounts = { total: 0, working: 0, waiting: 0, idle: 0, asleep: 0, stuck: 0 };
  for (const anim of anims) {
    c.total++;
    if (anim === "think" || anim === "write" || anim === "search" || anim === "run") c.working++;
    else if (anim === "call") c.waiting++;
    else if (anim === "sleep") c.asleep++;
    else if (anim === "stuck") c.stuck++;
    else c.idle++;
  }
  return c;
}

export const sameCounts = (a: SummaryCounts, b: SummaryCounts): boolean =>
  a.total === b.total &&
  a.working === b.working &&
  a.waiting === b.waiting &&
  a.idle === b.idle &&
  a.asleep === b.asleep &&
  a.stuck === b.stuck;
