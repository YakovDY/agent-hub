/** FB-49 P11: the host `context` frame and the one parser of the SDK answer. */
import { describe, expect, it } from "vitest";
import { ContextFrame, HostToCoreFrame, parseContextUsage } from "../src/protocol/v1.ts";

const answer = {
  totalTokens: 19210,
  maxTokens: 400000,
  model: "claude-haiku-5-5",
  categories: [
    { id: "system_prompt", name: "System prompt", tokens: 5000, kind: "used" },
    { id: "messages", name: "Messages", tokens: 14210, kind: "used" },
    { id: "free_space", name: "Free space", tokens: 380790, kind: "free" },
    { id: "autocompact_buffer", name: "Buffer", tokens: 20000, kind: "buffer" },
  ],
  memoryFiles: [{ path: "/secret/CLAUDE.md", tokens: 5 }],
};

describe("parseContextUsage", () => {
  it("keeps ids, tokens and kinds only", () => {
    const parsed = parseContextUsage(answer);
    expect(parsed).toEqual({
      model: "claude-haiku-5-5",
      usedTokens: 19210,
      limitTokens: 400000,
      categories: [
        { id: "system_prompt", tokens: 5000, kind: "used" },
        { id: "messages", tokens: 14210, kind: "used" },
        { id: "free_space", tokens: 380790, kind: "free" },
        { id: "autocompact_buffer", tokens: 20000, kind: "buffer" },
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });
  it("rejects malformed totals", () => {
    expect(parseContextUsage(null)).toBeNull();
    expect(parseContextUsage({ ...answer, totalTokens: -1 })).toBeNull();
    expect(parseContextUsage({ ...answer, totalTokens: Number.NaN })).toBeNull();
    expect(parseContextUsage({ ...answer, maxTokens: 0 })).toBeNull();
    expect(parseContextUsage({ ...answer, maxTokens: "x" })).toBeNull();
  });
  it("sums unknown ids per kind under other and drops deferred, empty and unknown kinds", () => {
    const parsed = parseContextUsage({
      ...answer,
      categories: [
        { id: "future_thing", name: "Secret Plugin Name", tokens: 10, kind: "used" },
        { name: "no id", tokens: 5, kind: "used" },
        { id: "mcp_tools", tokens: 99, kind: "deferred" },
        { id: "skills", tokens: 0, kind: "used" },
        { id: "skills", tokens: 3, kind: "weird" },
        { id: "skills", tokens: Number.NaN, kind: "used" },
        { id: "other_free", tokens: 7, kind: "free" },
      ],
    });
    expect(parsed?.categories).toEqual([
      { id: "other", tokens: 15, kind: "used" },
      { id: "other", tokens: 7, kind: "free" },
    ]);
  });
  it("yields frames the union accepts", () => {
    const parsed = parseContextUsage(answer);
    const frame = { t: "context", ...parsed, at: "2026-12-18T00:00:00.000Z" };
    expect(ContextFrame.safeParse(frame).success).toBe(true);
    expect(HostToCoreFrame.safeParse(frame).success).toBe(true);
    expect(HostToCoreFrame.safeParse({ ...frame, limitTokens: 0 }).success).toBe(false);
  });
});
