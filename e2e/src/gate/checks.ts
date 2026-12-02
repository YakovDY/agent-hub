/**
 * Pure helpers of the end-to-end gate (story 1.11): the user-message audit (no session got
 * input from the hub), the hook dispatch gap (harness `hook_started` arrival against the
 * ingress `hook_received.receivedAt`), the `git status --porcelain` comparison, and the drift
 * copy of the hook fixture for `doctor --fixture`.
 */

/** The text of a stream `user` message, or null when it holds only tool results. */
export function userText(message: Record<string, unknown>): string | null {
  const content = (message.message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const blocks = content as Array<{ type?: string; text?: string }>;
  if (blocks.length > 0 && blocks.every((block) => block.type === "tool_result")) return null;
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

export interface AuditedSession {
  sessionId: string;
  /** Texts the harness sent, in order. */
  sent: readonly string[];
  /** Parsed stream messages. */
  messages: ReadonlyArray<Record<string, unknown>>;
}

const LOCAL_COMMAND_TAG =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat)>/;

/**
 * A user message the CLI writes itself for a local slash command (`/clear`): its command
 * echo or output, not input from anyone.
 */
export function isLocalCommandEcho(text: string): boolean {
  return LOCAL_COMMAND_TAG.test(text);
}

/**
 * Problems with the user messages of `sessions`: every echoed user message (with
 * `--replay-user-messages`) must be one the harness sent (a local command's own echo aside),
 * and no session may have more results than turns sent. Empty when the hub sent nothing.
 */
export function auditUserMessages(sessions: readonly AuditedSession[]): string[] {
  const problems: string[] = [];
  for (const session of sessions) {
    const short = session.sessionId.slice(0, 8);
    for (const message of session.messages) {
      if (message.type !== "user") continue;
      const text = userText(message);
      if (text === null || isLocalCommandEcho(text)) continue;
      if (!session.sent.includes(text)) {
        problems.push(`${short}: a user message the harness did not send`);
      }
    }
    const results = session.messages.filter((m) => m.type === "result").length;
    if (results > session.sent.length) {
      problems.push(`${short}: ${results} results for ${session.sent.length} sent message(s)`);
    }
  }
  return [...new Set(problems)];
}

export interface TimedEvent {
  event: string;
  /** Epoch ms. */
  at: number;
}

export interface HookGap {
  event: string;
  /** Ingress receipt minus harness `hook_started` arrival, ms (may be negative). */
  gapMs: number;
}

/** The `hook_started` stream messages as `{event, at}`, in arrival order. */
export function hookStarts(
  messages: ReadonlyArray<{ at: number; message: Record<string, unknown> }>,
): TimedEvent[] {
  return messages
    .filter((m) => m.message.type === "system" && m.message.subtype === "hook_started")
    .map((m) => ({ event: String(m.message.hook_event ?? ""), at: m.at }))
    .filter((e) => e.event.length > 0);
}

/** Pairs the i-th start of each event with the i-th receipt of that event. */
export function pairHookGaps(
  started: readonly TimedEvent[],
  received: readonly TimedEvent[],
): HookGap[] {
  const byEvent = (list: readonly TimedEvent[]) => {
    const map = new Map<string, number[]>();
    for (const { event, at } of [...list].sort((a, b) => a.at - b.at)) {
      const times = map.get(event) ?? [];
      times.push(at);
      map.set(event, times);
    }
    return map;
  };
  const starts = byEvent(started);
  const receipts = byEvent(received);
  const gaps: HookGap[] = [];
  for (const [event, times] of starts) {
    const got = receipts.get(event) ?? [];
    for (let i = 0; i < Math.min(times.length, got.length); i += 1) {
      gaps.push({ event, gapMs: (got[i] as number) - (times[i] as number) });
    }
  }
  return gaps;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export interface GapSummary {
  count: number;
  medianMs: number | null;
  maxMs: number | null;
  byEvent: Array<{ event: string; count: number; medianMs: number; maxMs: number }>;
}

export function summarizeGaps(gaps: readonly HookGap[]): GapSummary {
  const events = [...new Set(gaps.map((g) => g.event))].sort();
  const values = gaps.map((g) => g.gapMs);
  return {
    count: gaps.length,
    medianMs: median(values),
    maxMs: values.length === 0 ? null : Math.max(...values),
    byEvent: events.map((event) => {
      const own = gaps.filter((g) => g.event === event).map((g) => g.gapMs);
      return {
        event,
        count: own.length,
        medianMs: median(own) as number,
        maxMs: Math.max(...own),
      };
    }),
  };
}

/** `hook gap (hook_started → ingress): n 12, median 18 ms, max 40 ms; SessionStart 1×…`. */
export function formatGaps(summary: GapSummary): string {
  if (summary.count === 0) return "hook gap (hook_started → ingress receipt): no pairs";
  const per = summary.byEvent
    .map((e) => `${e.event} ${e.count}× median ${e.medianMs} ms max ${e.maxMs} ms`)
    .join("; ");
  return (
    `hook gap (hook_started → ingress receipt): n ${summary.count}, median ` +
    `${summary.medianMs} ms, max ${summary.maxMs} ms (${per})`
  );
}

/** Lines added to and removed from `git status --porcelain` output; both empty when equal. */
export function porcelainDiff(
  before: string,
  after: string,
): { added: string[]; removed: string[] } {
  const lines = (text: string) => text.split("\n").filter((line) => line.trim().length > 0);
  const a = lines(before);
  const b = lines(after);
  return {
    added: b.filter((line) => !a.includes(line)),
    removed: a.filter((line) => !b.includes(line)),
  };
}

/**
 * A copy of a recorded `hooks.json` with `session_id` renamed to `sessionId` in the first
 * `SessionStart` payload only (the drift doctor must report). Throws when there is none.
 */
export function renameSessionIdOnce(hooks: unknown): unknown {
  const copy = structuredClone(hooks) as {
    sequences?: Array<{ hooks?: Array<{ payload?: Record<string, unknown> }> }>;
  };
  for (const sequence of copy.sequences ?? []) {
    for (const hook of sequence.hooks ?? []) {
      const payload = hook.payload;
      if (payload?.hook_event_name !== "SessionStart" || !("session_id" in payload)) continue;
      payload.sessionId = payload.session_id;
      delete payload.session_id;
      return copy;
    }
  }
  throw new Error("no SessionStart payload with session_id in hooks.json");
}
