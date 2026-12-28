/** FB-115: the proposed next message in the runtime's per-session memory. */
import { describe, expect, it } from "vitest";
import { memoryView, type SessionMemory, upsertItemOf } from "./session-memory.ts";

const ID = "demo:s1";
const suggestion = { text: "add a test", at: "2026-12-28T10:00:00.000Z" };

describe("session memory: suggestion", () => {
  const sessions = new Map<string, SessionMemory>();
  const view = memoryView(sessions);
  const upsert = (data: Record<string, unknown>) => {
    const item = upsertItemOf(sessions, ID, { sessionId: "s1", ...data }, () => 0);
    item.apply?.();
    return item;
  };
  const wire = (state: string, live = true) =>
    view.wire({ sessionId: ID, state, live } as never) as { suggestion?: unknown };

  it("is shown only on a live idle session, never handed to the roster, and cleared", () => {
    upsert({});
    expect("suggestion" in wire("idle")).toBe(false);
    const item = upsert({ suggestion });
    expect(JSON.stringify(item.data)).not.toContain("add a test");
    expect(wire("idle").suggestion).toEqual(suggestion);
    expect(wire("working").suggestion).toBeNull();
    expect(wire("waiting").suggestion).toBeNull();
    expect(wire("idle", false).suggestion).toBeNull();
    upsert({ display: { state: "working" } });
    expect(wire("idle").suggestion).toBeNull();
    upsert({ display: null, suggestion: null });
    expect(wire("idle").suggestion).toBeNull();
  });
});
