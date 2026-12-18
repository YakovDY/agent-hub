import { describe, expect, it } from "vitest";
import { contextReadingOf } from "./transcript.ts";

function assistant(over: Record<string, unknown> = {}, usage?: Record<string, unknown> | null) {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-18T10:00:00.000Z",
    message: {
      model: "claude-haiku-5-5",
      usage:
        usage === null
          ? undefined
          : (usage ?? {
              input_tokens: 2,
              cache_creation_input_tokens: 2011,
              cache_read_input_tokens: 16859,
              output_tokens: 4,
            }),
    },
    ...over,
  });
}

describe("contextReadingOf", () => {
  it("sums input and cache tokens, no output tokens", () => {
    expect(contextReadingOf(assistant())).toEqual({
      model: "claude-haiku-5-5",
      usedTokens: 18872,
      at: "2026-12-18T10:00:00.000Z",
    });
  });
  it("takes the newest main-agent row and skips sidechain, synthetic and usage-less rows", () => {
    const tail = [
      assistant({ timestamp: "2026-12-18T09:00:00.000Z" }),
      assistant({ isSidechain: true }, { input_tokens: 999 }),
      assistant({ message: { model: "<synthetic>", usage: { input_tokens: 5 } } }),
      assistant({}, null),
      assistant({ isApiErrorMessage: true }),
      "",
    ].join("\n");
    expect(contextReadingOf(tail)?.at).toBe("2026-12-18T09:00:00.000Z");
  });
  it("is null after a compaction", () => {
    const tail = [assistant(), JSON.stringify({ type: "system", subtype: "compact_boundary" })];
    expect(contextReadingOf(tail.join("\n"))).toBeNull();
    expect(contextReadingOf([...tail].reverse().join("\n"))?.usedTokens).toBe(18872);
  });
  it("ignores a cut first line, malformed numbers and rows without a time", () => {
    expect(contextReadingOf(`{"cut":\n${assistant()}`)?.usedTokens).toBe(18872);
    expect(contextReadingOf(assistant({}, { input_tokens: -1 }))).toBeUndefined();
    expect(contextReadingOf(assistant({}, { input_tokens: "x" }))).toBeUndefined();
    expect(contextReadingOf(assistant({ timestamp: "nope" }))).toBeUndefined();
    expect(contextReadingOf("")).toBeUndefined();
  });
});
