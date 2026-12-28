import type { SessionSuggestion } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ClaudeSuggestions, SUGGESTION_SESSIONS_MAX } from "./suggestions.ts";

const value = (text: string) => ({ text, at: "2026-12-28T10:00:00.000Z" });

function keeper(enabled = true) {
  const calls: Array<[string, SessionSuggestion | null]> = [];
  const state = { enabled };
  const suggestions = new ClaudeSuggestions({
    onChange: (sessionId, next) => calls.push([sessionId, next]),
    enabled: () => state.enabled,
  });
  return { suggestions, calls, state };
}

describe("ClaudeSuggestions (FB-115)", () => {
  it("tells only changes, and null only after a value", () => {
    const { suggestions, calls } = keeper();
    suggestions.report("s", null);
    suggestions.report("s", value("a"));
    suggestions.report("s", value("a"));
    suggestions.report("s", value("b"));
    suggestions.report("s", null);
    suggestions.report("s", null);
    expect(calls).toEqual([
      ["s", value("a")],
      ["s", value("b")],
      ["s", null],
    ]);
  });

  it("forgets a session without a word", () => {
    const { suggestions, calls } = keeper();
    suggestions.report("s", value("a"));
    suggestions.forget("s");
    suggestions.report("s", null);
    expect(calls).toHaveLength(1);
  });

  it("drops proposals while switched off", () => {
    const { suggestions, calls, state } = keeper(false);
    suggestions.report("s", value("a"));
    expect(calls).toEqual([]);
    state.enabled = true;
    suggestions.report("s", value("a"));
    state.enabled = false;
    suggestions.report("s", value("b"));
    expect(calls).toEqual([
      ["s", value("a")],
      ["s", null],
    ]);
  });

  it("clears the oldest beyond the bound", () => {
    const { suggestions, calls } = keeper();
    for (let i = 0; i <= SUGGESTION_SESSIONS_MAX; i += 1) suggestions.report(`s${i}`, value("a"));
    expect(calls.filter(([, next]) => next === null)).toEqual([["s0", null]]);
  });
});
