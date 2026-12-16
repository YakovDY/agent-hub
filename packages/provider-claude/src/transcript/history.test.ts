import { describe, expect, it } from "vitest";
import { loadListSessionsFixture } from "../../../core/test/support/transcript.ts";
import {
  createSdkTranscriptReader,
  HISTORY_TITLE_MAX,
  historyTitle,
  type ListSessionsFn,
  sessionKeys,
  toHistoryEntry,
} from "./index.ts";

const SECRET = "the first prompt says something private";

describe("transcript adapter: history", () => {
  it("maps the named fields only and never carries firstPrompt", () => {
    const entry = toHistoryEntry({
      sessionId: "s1",
      summary: "Summary",
      customTitle: "  Custom  ",
      firstPrompt: SECRET,
      lastModified: 2000,
      createdAt: 1000,
      gitBranch: "main",
      cwd: "/w/a",
      fileSize: 10,
      tag: "x",
    });
    expect(entry).toEqual({
      sessionId: "s1",
      title: "Custom",
      customTitle: "Custom",
      summary: "Summary",
      lastModified: 2000,
      createdAt: 1000,
      gitBranch: "main",
      cwd: "/w/a",
    });
    expect(JSON.stringify(entry)).not.toContain(SECRET);
  });

  it("titles are customTitle, else summary, trimmed and cut to 200 characters", () => {
    expect(historyTitle(undefined, " Sum ")).toBe("Sum");
    expect(historyTitle("   ", "Sum")).toBe("Sum");
    expect(historyTitle(undefined, "")).toBeNull();
    expect(historyTitle("x".repeat(300), "Sum")).toHaveLength(HISTORY_TITLE_MAX);
  });

  it("drops entries without a sessionId or lastModified; optional fields become null", () => {
    expect(toHistoryEntry({ summary: "x", lastModified: 1 })).toBeNull();
    expect(toHistoryEntry({ sessionId: "s", lastModified: "1" })).toBeNull();
    expect(toHistoryEntry(null)).toBeNull();
    expect(toHistoryEntry({ sessionId: "s", lastModified: 5, summary: "" })).toEqual({
      sessionId: "s",
      title: null,
      customTitle: null,
      summary: null,
      lastModified: 5,
      createdAt: null,
      gitBranch: null,
      cwd: null,
    });
  });

  it("always passes dir and includeWorktrees: true; refuses a missing or relative dir", async () => {
    const calls: Array<Parameters<ListSessionsFn>[0]> = [];
    const reader = createSdkTranscriptReader(async (options) => {
      calls.push(options);
      return [{ sessionId: "s1", summary: "S", lastModified: 1, firstPrompt: SECRET }];
    });
    const entries = await reader.listSessions("/w/a");
    expect(calls).toEqual([{ dir: "/w/a", includeWorktrees: true }]);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
    await expect(reader.listSessions("")).rejects.toThrow(TypeError);
    await expect(reader.listSessions("relative/dir")).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(1);
  });

  it("maps every recorded listSessions entry (fixture from agent-hub's harness sessions)", () => {
    const fixture = loadListSessionsFixture("/sandbox");
    const raw = fixture.dirs.flatMap((dir) => dir.sessions);
    expect(raw.length).toBeGreaterThan(0);
    for (const info of raw) {
      expect(info).not.toHaveProperty("firstPrompt");
      const entry = toHistoryEntry(info);
      expect(entry?.sessionId).toBe(info.sessionId);
      expect(entry?.title).toBe(historyTitle(info.customTitle, info.summary));
      expect(entry?.cwd?.startsWith("/sandbox/")).toBe(true);
    }
  });

  it("sessionKeys: listSessions({dir, includeWorktrees: false, limit: 1}); the first item's sorted keys, never values", async () => {
    const calls: Array<Parameters<ListSessionsFn>[0]> = [];
    const fixture = loadListSessionsFixture("/sandbox");
    const first = fixture.dirs[0]?.sessions[0];
    const keys = await sessionKeys("/w/a", async (options) => {
      calls.push(options);
      return [
        { ...first, firstPrompt: SECRET },
        { sessionId: "ignored", extra: 1 },
      ];
    });
    expect(calls).toEqual([{ dir: "/w/a", includeWorktrees: false, limit: 1 }]);
    expect(keys).toEqual([...Object.keys(first ?? {}), "firstPrompt"].sort());
    expect(keys).toEqual(expect.arrayContaining(["sessionId", "summary", "lastModified"]));
    expect(JSON.stringify(keys)).not.toContain(SECRET);
    expect(JSON.stringify(keys)).not.toContain("/sandbox");
  });

  it("sessionKeys: null for an empty list, bounded names, refuses a relative dir", async () => {
    expect(await sessionKeys("/w/a", async () => [])).toBeNull();
    const long = "k".repeat(65);
    const many = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`k${String(i).padStart(2, "0")}`, i]),
    );
    const keys = await sessionKeys("/w/a", async () => [{ ...many, [long]: 1 }]);
    expect(keys).toHaveLength(64);
    expect(keys).not.toContain(long);
    await expect(sessionKeys("relative", async () => [])).rejects.toThrow(TypeError);
    await expect(
      sessionKeys("/w/a", async () => {
        throw new Error("sdk down");
      }),
    ).rejects.toThrow("sdk down");
  });
});
