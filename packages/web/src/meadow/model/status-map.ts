import type { MainAnim } from "../art/frames.ts";

/** What the status map reads of a session; the activity kind comes from the core (R3, AD-86). */
export interface StatusInput {
  state: string;
  activity?: { kind: string } | null;
  alert?: string | null;
}

/**
 * The animation of a main slime, first match (AD-86): `ended` → `end`; `waiting` or kind
 * `calling_user` → `call`; `asleep` or kind `sleeping` → `sleep`; `idle` → `idle` (also with
 * `alert: turn_error`: a main slime never shows `stuck`, user 2026-12-07); `working` with kind
 * `thinking|writing|searching|running` → `think|write|search|run`, any other kind → `think`;
 * every other value (the enums are open) → `idle`.
 */
export function mapStatus(s: StatusInput): MainAnim {
  const kind = s.activity?.kind ?? null;
  if (s.state === "ended") return "end";
  if (s.state === "waiting" || kind === "calling_user") return "call";
  if (s.state === "asleep" || kind === "sleeping") return "sleep";
  if (s.state === "idle") return "idle";
  if (s.state === "working") {
    if (kind === "writing") return "write";
    if (kind === "searching") return "search";
    if (kind === "running") return "run";
    return "think";
  }
  return "idle";
}
