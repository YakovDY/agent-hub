/** The gate's step report: the expected step count and the not-run list (E02 story 7). */
import { describe, expect, it } from "vitest";
import { formatTotals, gateExitCode, notRunResults, runSteps, type StepDef } from "./report.ts";

const def = (n: number, fail = false, always = false): StepDef => ({
  n,
  name: `step ${n}`,
  ...(always ? { always } : {}),
  async run() {
    if (fail) throw new Error("boom");
  },
});

describe("gate report", () => {
  it("exits 0 only when exactly the expected steps all passed", async () => {
    const results = await runSteps([def(1), def(2)]);
    expect(gateExitCode(results, 2)).toBe(0);
    expect(gateExitCode(results, 3)).toBe(1);
    expect(gateExitCode(await runSteps([def(1, true), def(2)]), 2)).toBe(1);
  });

  it("lists steps of a later gate as not run, and counts them in the totals", async () => {
    const e01 = await runSteps([def(1, true), def(2), def(3, false, true)]);
    const all = [...e01, ...notRunResults([def(1), def(2)])];
    expect(all.map((r) => r.status)).toEqual(["FAIL", "NOT RUN", "PASS", "NOT RUN", "NOT RUN"]);
    expect(gateExitCode(all, 5)).toBe(1);
    expect(formatTotals(all)).toBe("e2e: 1 passed, 1 failed, 3 not run");
  });
});
