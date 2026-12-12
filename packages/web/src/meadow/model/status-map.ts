import type { MainAnim } from "../art/frames.ts";
import type { SubAnim } from "../art/sub-frames.ts";

/** What the status map reads of a session; the activity kind comes from the core (R3, AD-86). */
export interface StatusInput {
  state: string;
  activity?: { kind: string } | null;
  alert?: string | null;
}

/** What the subagent map reads of a `SubagentSummary`. */
export interface SubStatusInput {
  state: string;
  endReason?: string | null;
}

/**
 * The animation of a subagent slime (AD-86), first match: `finished` → `sub-err` when the
 * `endReason` is `interrupted` or `session_gone`, else `sub-done`; `flagged_stuck` → `stuck`;
 * `silent` or `status_asked` → `sub-silent`; `running` and any other value (the enums are
 * open) → `sub-work`.
 */
export function mapSubagent(s: SubStatusInput): SubAnim {
  if (s.state === "finished") {
    return s.endReason === "interrupted" || s.endReason === "session_gone" ? "sub-err" : "sub-done";
  }
  if (s.state === "flagged_stuck") return "stuck";
  if (s.state === "silent" || s.state === "status_asked") return "sub-silent";
  return "sub-work";
}

/**
 * The animation of a main slime, first match (AD-86): `ended` → `end`; `waiting` or kind
 * `calling_user` → `call`; `asleep` or kind `sleeping` → `sleep`; `idle` → `idle` (also with
 * `alert: turn_error`: a main slime never shows `stuck`, user 2026-12-07) but `wait` (the
 * hourglass) when the kind is `waiting_background` (FB-54, 2026-12-12); `working` with kind
 * `thinking|writing|searching|running` → `think|write|search|run`, any other kind → `think`;
 * every other value (the enums are open) → `idle`.
 */
export function mapStatus(s: StatusInput): MainAnim {
  const kind = s.activity?.kind ?? null;
  if (s.state === "ended") return "end";
  if (s.state === "waiting" || kind === "calling_user") return "call";
  if (s.state === "asleep" || kind === "sleeping") return "sleep";
  if (s.state === "idle") return kind === "waiting_background" ? "wait" : "idle";
  if (s.state === "working") {
    if (kind === "writing") return "write";
    if (kind === "searching") return "search";
    if (kind === "running") return "run";
    return "think";
  }
  return "idle";
}
