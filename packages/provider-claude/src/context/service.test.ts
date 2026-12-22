import type { SessionContext } from "@agent-hub/contract";
import type { Logger } from "@agent-hub/platform/log";
import type { ContextFrame } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeContexts } from "./service.ts";

const log = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;
const T0 = Date.parse("2026-12-18T10:00:00.000Z");

function frame(used: number, over: Partial<ContextFrame> = {}, atMs = Date.now()): ContextFrame {
  return {
    t: "context",
    model: "claude-haiku-5-5",
    usedTokens: used,
    limitTokens: 400000,
    categories: [
      { id: "messages", tokens: used, kind: "used" },
      { id: "free_space", tokens: 400000 - used, kind: "free" },
    ],
    at: new Date(atMs).toISOString(),
    ...over,
  };
}

function reading(used: number, atMs: number, model = "claude-haiku-5-5") {
  return { model, usedTokens: used, at: new Date(atMs).toISOString() };
}

let calls: Array<[string, SessionContext | null]>;
let persisted: unknown[];
let contexts: ClaudeContexts;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  calls = [];
  persisted = [];
  contexts = new ClaudeContexts({
    onChange: (id, value) => calls.push([id, value]),
    persistWindows: (value) => persisted.push(value),
    log,
  });
});
afterEach(() => {
  contexts.stop();
  vi.useRealTimers();
});

describe("ClaudeContexts", () => {
  it("holds the exact host value with labelled detail", () => {
    contexts.hostReported("s1", frame(19210));
    expect(contexts.get("s1")).toEqual({
      usedTokens: 19210,
      limitTokens: 400000,
      pct: 4.8,
      approximate: false,
      at: new Date(T0).toISOString(),
    });
    expect(contexts.detail("s1")?.categories).toEqual([
      { id: "messages", label: "Повідомлення", tokens: 19210, kind: "used" },
      { id: "free_space", label: "Вільно", tokens: 380790, kind: "free" },
    ]);
    contexts.setLocale("en");
    expect(contexts.detail("s1")?.categories[0]?.label).toBe("Messages");
    expect(contexts.get("nope")).toBeNull();
    expect(contexts.detail("nope")).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("learns the window from a frame and persists it", () => {
    contexts.hostReported("s1", frame(100));
    expect(persisted).toEqual([[["claude-haiku-5-5", 400000]]]);
    contexts.hostReported("s1", frame(200));
    expect(persisted).toHaveLength(1);
    contexts.hostReported("s1", frame(300, { limitTokens: 200000 }));
    expect(persisted).toHaveLength(2);
  });

  it("chain: a host frame gives localised detail and a stored window that a fresh instance restores", () => {
    // The plugin harness cannot link a fake host (needs the core's services); this is the closest seam.
    contexts.hostReported("s1", frame(19210));
    expect(contexts.detail("s1")?.categories.map((row) => row.label)).toEqual([
      "Повідомлення",
      "Вільно",
    ]);
    expect(persisted.at(-1)).toEqual([["claude-haiku-5-5", 400000]]);
    const fresh = new ClaudeContexts({
      onChange: () => {},
      persistWindows: () => {},
      log,
    });
    fresh.restore(JSON.parse(JSON.stringify(persisted.at(-1))));
    fresh.transcriptRead("s2", reading(18872, T0));
    expect(fresh.get("s2")).toMatchObject({ limitTokens: 400000, approximate: true });
  });

  it("estimates from the transcript against the learned window, hidden when unknown", () => {
    contexts.transcriptRead("s2", reading(18872, T0));
    expect(contexts.get("s2")).toBeNull();
    expect(calls).toHaveLength(0);
    contexts.hostReported("s1", frame(100)); // learns 400 000
    expect(calls.map(([id]) => id)).toContain("s2");
    expect(contexts.get("s2")).toEqual({
      usedTokens: 18872,
      limitTokens: 400000,
      pct: 4.7,
      approximate: true,
      at: new Date(T0).toISOString(),
    });
    expect(contexts.detail("s2")).toBeNull();
  });

  it("an estimate above the window is hidden", () => {
    contexts.restore([["claude-haiku-5-5", 1000]]);
    contexts.transcriptRead("s2", reading(5000, T0));
    expect(contexts.get("s2")).toBeNull();
  });

  it("a live host beats the transcript; a dead host's value yields to a newer row only", () => {
    contexts.restore([["claude-haiku-5-5", 400000]]);
    contexts.hostReported("s1", frame(1000, {}, T0));
    contexts.transcriptRead("s1", reading(50000, T0 + 60_000));
    expect(contexts.get("s1")?.usedTokens).toBe(1000);
    contexts.hostEnded("s1");
    expect(contexts.get("s1")).toMatchObject({ usedTokens: 50000, approximate: true });
    expect(contexts.detail("s1")).toBeNull();
    contexts.transcriptRead("s1", reading(900, T0 - 60_000));
    expect(contexts.get("s1")).toMatchObject({ usedTokens: 1000, approximate: false });
    expect(contexts.detail("s1")).not.toBeNull();
  });

  it("a dead host's value is hidden when a newer row cannot be estimated", () => {
    contexts.hostReported("u", frame(1000, {}, T0));
    contexts.hostEnded("u");
    contexts.transcriptRead("u", reading(5000, T0 + 60_000, "unknown-model"));
    expect(contexts.get("u")).toBeNull();
    expect(contexts.detail("u")).toBeNull();
    contexts.hostReported("v", frame(1000, { limitTokens: 4000 }, T0));
    contexts.hostEnded("v");
    contexts.transcriptRead("v", reading(5000, T0 + 60_000, "claude-haiku-5-5"));
    expect(contexts.get("v")).toBeNull();
    expect(contexts.detail("v")).toBeNull();
  });

  it("a null reading clears only sessions without a host value", () => {
    contexts.restore([["claude-haiku-5-5", 400000]]);
    contexts.transcriptRead("a", reading(5000, T0));
    expect(contexts.get("a")).not.toBeNull();
    vi.advanceTimersByTime(20_000);
    contexts.transcriptRead("a", null);
    expect(contexts.get("a")).toBeNull();
    expect(calls.at(-1)).toEqual(["a", null]);
    contexts.hostReported("b", frame(1000));
    contexts.hostEnded("b");
    contexts.transcriptRead("b", null);
    expect(contexts.get("b")?.usedTokens).toBe(1000);
  });

  it("sends at most once per 10 s with a trailing update, null at once", () => {
    contexts.hostReported("s1", frame(1000));
    expect(calls).toHaveLength(1);
    contexts.hostReported("s1", frame(2000));
    contexts.hostReported("s1", frame(3000));
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(10_249);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[1]?.usedTokens).toBe(3000);
    // unchanged fill (only `at` moves): nothing
    vi.advanceTimersByTime(20_000);
    contexts.hostReported("s1", frame(3000));
    expect(calls).toHaveLength(2);
  });

  it("drops a pending trailing update when the value returns to what was sent", () => {
    contexts.hostReported("s1", frame(1000));
    contexts.hostReported("s1", frame(2000));
    contexts.hostReported("s1", frame(1000));
    vi.advanceTimersByTime(11_000);
    expect(calls).toHaveLength(1);
  });

  it("forget and stop clear timers", () => {
    contexts.hostReported("s1", frame(1000));
    contexts.hostReported("s1", frame(2000));
    contexts.forget("s1");
    vi.advanceTimersByTime(20_000);
    expect(calls).toHaveLength(1);
    expect(contexts.get("s1")).toBeNull();
  });

  it("keeps at most 500 sessions", () => {
    for (let i = 0; i < 510; i += 1) contexts.hostReported(`s${i}`, frame(100));
    expect(contexts.get("s0")).toBeNull();
    expect(contexts.get("s509")).not.toBeNull();
  });
});
