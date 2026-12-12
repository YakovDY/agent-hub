/**
 * Activity kind (AD-16 table, arch-epic "Activity kind"). Derived from `state` and the most
 * recently started open main-agent tool, never set directly by a row. Story 4 has no tools
 * (they come with hooks in story 1.5), so `openTool` is always null there.
 */
import type { ActivityKind, SessionState } from "@agent-hub/contract";

export interface ActivityValue {
  kind: ActivityKind;
  tool: string | null;
  /** Epoch ms. */
  since: number;
}

const WRITING = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SEARCHING = new Set(["Read", "Grep", "Glob", "WebSearch", "WebFetch"]);

/** The table's first matching row: kind and tool for `state` and the open main tool. */
export function activityKindOf(
  state: SessionState,
  openTool: string | null,
  /** FB-54: the session has background work that will wake it (tasks, monitors, scheduled wakes). */
  hasBackground = false,
): { kind: ActivityKind; tool: string | null } {
  switch (state) {
    case "asleep":
      return { kind: "sleeping", tool: null };
    case "ended":
      return { kind: "idle", tool: null };
    case "waiting":
      return { kind: "calling_user", tool: openTool };
    case "idle":
      return hasBackground
        ? { kind: "waiting_background", tool: null }
        : { kind: "idle", tool: null };
    case "working":
      if (openTool === null) return { kind: "thinking", tool: null };
      if (WRITING.has(openTool)) return { kind: "writing", tool: openTool };
      if (SEARCHING.has(openTool)) return { kind: "searching", tool: openTool };
      return { kind: "running", tool: openTool };
  }
}

/**
 * The activity after a change at `now`: `since` is kept from `previous` unless the kind or the
 * tool changed.
 */
export function deriveActivity(
  state: SessionState,
  openTool: string | null,
  previous: ActivityValue | null,
  now: number,
  hasBackground = false,
): ActivityValue {
  const { kind, tool } = activityKindOf(state, openTool, hasBackground);
  if (previous && previous.kind === kind && previous.tool === tool) {
    return { kind, tool, since: previous.since };
  }
  return { kind, tool, since: now };
}
