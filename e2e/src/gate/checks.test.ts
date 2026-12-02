import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  auditUserMessages,
  formatGaps,
  hookStarts,
  median,
  pairHookGaps,
  porcelainDiff,
  renameSessionIdOnce,
  summarizeGaps,
  userText,
} from "./checks.ts";
import { formatStep, formatTotals, gateExitCode, runSteps, type StepResult } from "./report.ts";

describe("gate step report", () => {
  it("runs steps in order; the first failure stops the rest except `always` steps", async () => {
    const ran: number[] = [];
    const step = (n: number, fail = false, always = false) => ({
      n,
      name: `step ${n}`,
      always,
      run: async (ctx: { note(text: string): void }) => {
        ran.push(n);
        ctx.note(`note ${n}`);
        if (fail) throw new Error(`boom ${n}`);
      },
    });
    const seen: StepResult[] = [];
    const results = await runSteps([step(1), step(2, true), step(3), step(4, false, true)], (r) =>
      seen.push(r),
    );
    expect(ran).toEqual([1, 2, 4]);
    expect(results.map((r) => r.status)).toEqual(["PASS", "FAIL", "NOT RUN", "PASS"]);
    expect(results[1]?.details).toEqual(["note 2", "boom 2"]);
    expect(seen).toEqual(results);
    expect(gateExitCode(results, 4)).toBe(1);
    expect(formatTotals(results)).toBe("e2e: 2 passed, 1 failed, 1 not run");
    expect(formatStep({ ...(results[2] as StepResult) })).toBe("NOT RUN  step  3  step 3");
    expect(formatStep({ n: 12, name: "Metrics", status: "PASS", details: ["x"], ms: 1500 })).toBe(
      "PASS     step 12  Metrics (1.5 s)\n           x",
    );
  });

  it("exit code is 0 only when all expected steps passed", async () => {
    const pass = await runSteps(
      Array.from({ length: 14 }, (_, i) => ({ n: i + 1, name: "s", run: async () => {} })),
    );
    expect(gateExitCode(pass)).toBe(0);
    expect(gateExitCode(pass.slice(0, 13))).toBe(1);
  });
});

describe("gate checks", () => {
  const user = (content: unknown) => ({ type: "user", message: { role: "user", content } });

  it("userText reads strings and text blocks; tool results are null", () => {
    expect(userText(user("hi"))).toBe("hi");
    expect(
      userText(
        user([
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ]),
      ),
    ).toBe("ab");
    expect(userText(user([{ type: "tool_result", content: "x" }]))).toBeNull();
  });

  it("audit: only harness-sent user messages; no more results than turns", () => {
    const clean = {
      sessionId: "aaaaaaaa-1",
      sent: ["Reply ok"],
      messages: [
        user("Reply ok"),
        user([{ type: "tool_result" }]),
        user("<local-command-stdout></local-command-stdout>"),
        { type: "result" },
      ],
    };
    expect(auditUserMessages([clean])).toEqual([]);
    const injected = {
      sessionId: "bbbbbbbb-2",
      sent: [],
      messages: [user("from the hub"), { type: "result" }],
    };
    expect(auditUserMessages([clean, injected])).toEqual([
      "bbbbbbbb: a user message the harness did not send",
      "bbbbbbbb: 1 results for 0 sent message(s)",
    ]);
  });

  it("hook gaps: i-th start of an event pairs with its i-th receipt; median and max", () => {
    const starts = hookStarts([
      { at: 100, message: { type: "system", subtype: "hook_started", hook_event: "SessionStart" } },
      { at: 150, message: { type: "system", subtype: "init" } },
      { at: 200, message: { type: "system", subtype: "hook_started", hook_event: "PreToolUse" } },
      { at: 300, message: { type: "system", subtype: "hook_started", hook_event: "PreToolUse" } },
      { at: 400, message: { type: "system", subtype: "hook_started", hook_event: "Stop" } },
    ]);
    expect(starts.map((s) => s.event)).toEqual([
      "SessionStart",
      "PreToolUse",
      "PreToolUse",
      "Stop",
    ]);
    const gaps = pairHookGaps(starts, [
      { event: "PreToolUse", at: 340 },
      { event: "SessionStart", at: 110 },
      { event: "PreToolUse", at: 230 },
      { event: "Notification", at: 500 },
    ]);
    expect(gaps).toEqual([
      { event: "SessionStart", gapMs: 10 },
      { event: "PreToolUse", gapMs: 30 },
      { event: "PreToolUse", gapMs: 40 },
    ]);
    const summary = summarizeGaps(gaps);
    expect(summary).toMatchObject({ count: 3, medianMs: 30, maxMs: 40 });
    expect(summary.byEvent).toEqual([
      { event: "PreToolUse", count: 2, medianMs: 35, maxMs: 40 },
      { event: "SessionStart", count: 1, medianMs: 10, maxMs: 10 },
    ]);
    expect(formatGaps(summary)).toContain("n 3, median 30 ms, max 40 ms");
    expect(formatGaps(summarizeGaps([]))).toContain("no pairs");
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
  });

  it("porcelain compare lists added and removed lines", () => {
    expect(porcelainDiff(" M a.ts\n?? b.md\n", "?? b.md\n M a.ts")).toEqual({
      added: [],
      removed: [],
    });
    expect(porcelainDiff(" M a.ts\n", " M a.ts\n?? sandbox-leak.txt\n")).toEqual({
      added: ["?? sandbox-leak.txt"],
      removed: [],
    });
  });

  it("fixture drift copy renames session_id in exactly one SessionStart payload", () => {
    const hooks = JSON.parse(
      readFileSync(
        new URL("../../../packages/core/fixtures/claude-2.1.333/hooks.json", import.meta.url),
        "utf8",
      ),
    );
    const drifted = renameSessionIdOnce(hooks) as typeof hooks;
    const payloads = (h: typeof hooks) =>
      h.sequences.flatMap((s: { hooks: Array<{ payload: Record<string, unknown> }> }) =>
        s.hooks.map((x) => x.payload),
      );
    const starts = payloads(drifted).filter(
      (p: Record<string, unknown>) => p.hook_event_name === "SessionStart",
    );
    expect(starts.filter((p: Record<string, unknown>) => !("session_id" in p))).toHaveLength(1);
    expect(starts.filter((p: Record<string, unknown>) => "sessionId" in p)).toHaveLength(1);
    expect(payloads(hooks).every((p: Record<string, unknown>) => "session_id" in p)).toBe(true);
    expect(() => renameSessionIdOnce({ sequences: [] })).toThrow();
  });
});
