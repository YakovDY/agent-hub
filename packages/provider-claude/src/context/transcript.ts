/**
 * FB-49 P11: the context fill of a session that has no host, read from the tail of its
 * transcript: input + cache tokens of the latest main-agent assistant message (the SDK's total
 * leaves the output tokens out). Pure; only the model id, a number and a time leave (AD-18).
 */

type Json = Record<string, unknown>;

export interface ContextReading {
  model: string;
  usedTokens: number;
  /** ISO time of the assistant row. */
  at: string;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number | null {
  if (value === undefined) return 0;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The reading of the newest usable assistant row of `tail` (rows newest last); null when a
 * compaction came after it; undefined when the tail holds no usable row (say nothing then). Skipped: sidechain (subagent) rows, synthetic and
 * API-error rows, rows without usage or time. A cut first line of a tail read is ignored.
 */
export function contextReadingOf(tail: string): ContextReading | null | undefined {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(row)) continue;
    if (row.type === "system" && row.subtype === "compact_boundary") return null;
    if (row.type !== "assistant" || row.isSidechain === true || row.isApiErrorMessage === true) {
      continue;
    }
    const message = isObject(row.message) ? row.message : null;
    const usage = message !== null && isObject(message.usage) ? message.usage : null;
    const model = message?.model;
    if (usage === null || typeof model !== "string" || model === "" || model === "<synthetic>") {
      continue;
    }
    if (typeof usage.input_tokens !== "number") continue;
    const input = count(usage.input_tokens);
    const created = count(usage.cache_creation_input_tokens);
    const read = count(usage.cache_read_input_tokens);
    if (input === null || created === null || read === null) continue;
    const time = typeof row.timestamp === "string" ? new Date(row.timestamp) : null;
    if (time === null || Number.isNaN(time.getTime())) continue;
    return { model, usedTokens: Math.round(input + created + read), at: time.toISOString() };
  }
  return undefined;
}
