/**
 * OQ-E02-3 measurement (E02 story 1, criterion 9): times a full SDK read of the largest
 * agent-hub session, the way the conversation adapter reads it.
 *
 *   node --conditions=development e2e/src/measure-conversation-read.ts
 *
 * Sessions come only from `listSessions` of agent-hub's own checkout (and its git worktrees);
 * the largest transcript by `fileSize` is read with `getSessionMessages({dir: its cwd,
 * includeSystemMessages: true})` five times, then once from `offset: count - 1` (a live read).
 * Only counts and milliseconds are printed: no ids, titles, paths or content.
 */
import { REPO_ROOT } from "./support/paths.ts";

const RUNS = 5;

export interface Measurement {
  sessions: number;
  messages: number;
  fileBytes: number;
  fullReadMs: number[];
  offsetReadMs: number;
}

function ms(started: number): number {
  return Math.round((performance.now() - started) * 10) / 10;
}

export async function measure(): Promise<Measurement> {
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  const listed = await sdk.listSessions({ dir: REPO_ROOT, includeWorktrees: true });
  const largest = [...listed]
    .filter((info) => typeof info.cwd === "string" && info.cwd.length > 0)
    .sort((a, b) => (b.fileSize ?? 0) - (a.fileSize ?? 0))[0];
  if (!largest?.cwd) throw new Error("no agent-hub session found");
  const options = { dir: largest.cwd, includeSystemMessages: true };
  const fullReadMs: number[] = [];
  let messages = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const started = performance.now();
    messages = (await sdk.getSessionMessages(largest.sessionId, options)).length;
    fullReadMs.push(ms(started));
  }
  const started = performance.now();
  await sdk.getSessionMessages(largest.sessionId, {
    ...options,
    offset: Math.max(0, messages - 1),
  });
  return {
    sessions: listed.length,
    messages,
    fileBytes: largest.fileSize ?? 0,
    fullReadMs,
    offsetReadMs: ms(started),
  };
}

if (import.meta.main) {
  const result = await measure();
  const sorted = [...result.fullReadMs].sort((a, b) => a - b);
  process.stdout.write(
    `measure-conversation-read: ${result.sessions} agent-hub sessions; largest transcript ` +
      `${result.fileBytes} bytes, ${result.messages} messages\n` +
      `measure-conversation-read: full read ms ${result.fullReadMs.join(", ")} ` +
      `(first ${result.fullReadMs[0]}, median ${sorted[Math.floor(sorted.length / 2)]})\n` +
      `measure-conversation-read: offset read ms ${result.offsetReadMs}\n`,
  );
}
