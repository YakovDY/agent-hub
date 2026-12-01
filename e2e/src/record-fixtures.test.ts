import { describe, expect, it } from "vitest";
import { filterFixtureRows, scrubPaths } from "./fixture-filter.ts";
import { LOCAL_PATH, onlyStep, parseClaudeVersion, withoutFirstPrompt } from "./record-fixtures.ts";

describe("record-fixtures helpers", () => {
  it("replaces the sandbox, then the home folder, in every string of recorded messages", () => {
    const messages = [
      {
        cwd: "/h/u/repo/sandbox/e2e/c",
        message: { content: [{ type: "tool_use", input: { file_path: "/h/u/.claude/x" } }] },
        n: 3,
      },
    ];
    const scrubbed = scrubPaths(messages, "/h/u/repo/sandbox", "/h/u", (path) => path);
    expect(scrubbed).toEqual([
      {
        cwd: "$SANDBOX/e2e/c",
        message: { content: [{ type: "tool_use", input: { file_path: "$HOME/.claude/x" } }] },
        n: 3,
      },
    ]);
    expect(LOCAL_PATH.test("/Users/u/x")).toBe(true);
    expect(LOCAL_PATH.test("$HOME/x")).toBe(false);
    expect(onlyStep(["--only", "conversation"])).toBe("conversation");
  });

  it("drops firstPrompt from SDK entries and keeps every other field", () => {
    const info = {
      sessionId: "s",
      summary: "S",
      firstPrompt: "secret",
      cwd: "/x",
      lastModified: 1,
    };
    expect(withoutFirstPrompt(info)).toEqual({
      sessionId: "s",
      summary: "S",
      cwd: "/x",
      lastModified: 1,
    });
    expect(withoutFirstPrompt(null)).toBeNull();
  });

  it("keeps only sandbox entries, prefix replaced (the list-sessions filter)", () => {
    const rows = filterFixtureRows(
      [
        withoutFirstPrompt({ sessionId: "in", cwd: "/r/sandbox/e2e/record", firstPrompt: "p" }),
        withoutFirstPrompt({ sessionId: "out", cwd: "/elsewhere", firstPrompt: "p" }),
      ],
      "/r/sandbox",
      (path) => path,
    );
    expect(rows).toEqual([{ sessionId: "in", cwd: "$SANDBOX/e2e/record" }]);
  });

  it("parses --only", () => {
    expect(onlyStep([])).toBeNull();
    expect(onlyStep(["--only", "list-sessions"])).toBe("list-sessions");
    expect(onlyStep(["--only", "hooks"])).toBe("hooks");
    expect(() => onlyStep(["--only", "nope"])).toThrow();
    expect(parseClaudeVersion("2.1.333 (Claude Code)")).toBe("2.1.333");
  });
});
