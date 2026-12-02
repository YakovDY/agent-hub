/**
 * The end-to-end gate's step report (story 1.11): numbered steps run in order; the first
 * failure stops the rest ("not run"), except steps marked `always` (step 14), which are
 * evaluated anyway. The exit code is 0 only when every step passed.
 */

export type StepStatus = "PASS" | "FAIL" | "NOT RUN";

export interface StepResult {
  n: number;
  name: string;
  status: StepStatus;
  /** Notes (PASS) or the failure message (FAIL). */
  details: string[];
  ms: number;
}

export interface StepContext {
  /** Adds a note printed under the step line. */
  note(text: string): void;
}

export interface StepDef {
  n: number;
  name: string;
  /** Evaluated even after an earlier failure (step 14). */
  always?: boolean;
  run(step: StepContext): Promise<void>;
}

/** Runs `steps` in order; `onResult` sees each result as it settles. */
export async function runSteps(
  steps: readonly StepDef[],
  onResult: (result: StepResult) => void = () => {},
): Promise<StepResult[]> {
  const results: StepResult[] = [];
  let failed = false;
  for (const def of steps) {
    if (failed && !def.always) {
      const result: StepResult = {
        n: def.n,
        name: def.name,
        status: "NOT RUN",
        details: [],
        ms: 0,
      };
      results.push(result);
      onResult(result);
      continue;
    }
    const details: string[] = [];
    const started = Date.now();
    let status: StepStatus = "PASS";
    try {
      await def.run({ note: (text) => details.push(text) });
    } catch (error) {
      status = "FAIL";
      details.push(error instanceof Error ? error.message : String(error));
      failed = true;
    }
    const result: StepResult = {
      n: def.n,
      name: def.name,
      status,
      details,
      ms: Date.now() - started,
    };
    results.push(result);
    onResult(result);
  }
  return results;
}

/** Results of `steps` that did not run (an earlier gate failed). */
export function notRunResults(steps: readonly Pick<StepDef, "n" | "name">[]): StepResult[] {
  return steps.map((def) => ({
    n: def.n,
    name: def.name,
    status: "NOT RUN" as const,
    details: [],
    ms: 0,
  }));
}

/** 0 when every one of `expected` steps reported PASS, else 1. */
export function gateExitCode(results: readonly StepResult[], expected = 14): 0 | 1 {
  return results.length === expected && results.every((r) => r.status === "PASS") ? 0 : 1;
}

/** `PASS     step  4  Start sessions (12.3 s)` plus indented details. */
export function formatStep(result: StepResult): string {
  const time = result.status === "NOT RUN" ? "" : ` (${(result.ms / 1000).toFixed(1)} s)`;
  const head = `${result.status.padEnd(7)}  step ${String(result.n).padStart(2)}  ${result.name}${time}`;
  return [head, ...result.details.map((d) => `           ${d}`)].join("\n");
}

/** `e2e: 14 passed, 0 failed, 0 not run`. */
export function formatTotals(results: readonly StepResult[]): string {
  const count = (status: StepStatus) => results.filter((r) => r.status === status).length;
  return `e2e: ${count("PASS")} passed, ${count("FAIL")} failed, ${count("NOT RUN")} not run`;
}
