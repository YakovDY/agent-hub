/**
 * Reads the usage lines `HarnessSession` appends to `AGENT_HUB_E2E_USAGE_FILE` (one per stream-json
 * `result` message: tokens, cost, turns). Only sessions the harness itself hosts report here;
 * sessions a hub core launches report to the core, not to the harness.
 */
import { existsSync, readFileSync } from "node:fs";

export interface UsageTotal {
  /** `result` messages seen: one per harness model turn that ended. */
  results: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
  /** Agentic turns the CLI counted (`num_turns`). */
  numTurns: number;
}

export function summarizeUsage(
  file: string | undefined = process.env.AGENT_HUB_E2E_USAGE_FILE,
): UsageTotal | null {
  if (file === undefined || file === "" || !existsSync(file)) return null;
  const total: UsageTotal = {
    results: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    numTurns: 0,
  };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    const usage = JSON.parse(line) as Partial<UsageTotal>;
    total.results += 1;
    total.inputTokens += usage.inputTokens ?? 0;
    total.outputTokens += usage.outputTokens ?? 0;
    total.cacheReadTokens += usage.cacheReadTokens ?? 0;
    total.cacheCreationTokens += usage.cacheCreationTokens ?? 0;
    total.costUsd += usage.costUsd ?? 0;
    total.numTurns += usage.numTurns ?? 0;
  }
  return total;
}

export function formatUsage(total: UsageTotal): string {
  return (
    `harness usage: ${total.results} result(s), ${total.numTurns} agentic turn(s), ` +
    `${total.inputTokens} in / ${total.outputTokens} out / ${total.cacheReadTokens} cache-read / ` +
    `${total.cacheCreationTokens} cache-write tokens, $${total.costUsd.toFixed(4)}`
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  const total = summarizeUsage(process.argv[2]);
  process.stdout.write(`${total ? formatUsage(total) : "no usage recorded"}\n`);
}
