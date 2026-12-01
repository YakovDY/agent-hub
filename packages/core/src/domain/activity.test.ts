import { describe, expect, it } from "vitest";
import { activityKindOf, deriveActivity } from "./activity.ts";

describe("activity (AD-16 table)", () => {
  it("derives the state rows with no open tool", () => {
    expect(activityKindOf("asleep", null)).toEqual({ kind: "sleeping", tool: null });
    expect(activityKindOf("ended", null)).toEqual({ kind: "idle", tool: null });
    expect(activityKindOf("idle", null)).toEqual({ kind: "idle", tool: null });
    expect(activityKindOf("waiting", null)).toEqual({ kind: "calling_user", tool: null });
    expect(activityKindOf("working", null)).toEqual({ kind: "thinking", tool: null });
  });

  it("is ready for story 1.5's open tool", () => {
    expect(activityKindOf("working", "Edit")).toEqual({ kind: "writing", tool: "Edit" });
    expect(activityKindOf("working", "Grep")).toEqual({ kind: "searching", tool: "Grep" });
    expect(activityKindOf("working", "mcp__x__y")).toEqual({ kind: "running", tool: "mcp__x__y" });
    expect(activityKindOf("waiting", "Bash")).toEqual({ kind: "calling_user", tool: "Bash" });
    expect(activityKindOf("idle", "Bash")).toEqual({ kind: "idle", tool: null });
  });

  it("keeps since while kind and tool stay; resets it when either changes", () => {
    const first = deriveActivity("idle", null, null, 1000);
    expect(first).toEqual({ kind: "idle", tool: null, since: 1000 });
    // idle -> ended keeps kind idle: since stays.
    expect(deriveActivity("ended", null, first, 2000)).toEqual({
      kind: "idle",
      tool: null,
      since: 1000,
    });
    const working = deriveActivity("working", null, first, 3000);
    expect(working.since).toBe(3000);
    expect(deriveActivity("working", "Edit", working, 4000).since).toBe(4000);
  });
});
