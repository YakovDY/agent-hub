import { describe, expect, it } from "vitest";
import { isIgnoredByAny, matchesIgnoredFolder } from "./ignored-folders.ts";

describe("matchesIgnoredFolder", () => {
  it("keeps plain entries as a path prefix from the root", () => {
    expect(matchesIgnoredFolder("sandbox", "sandbox")).toBe(true);
    expect(matchesIgnoredFolder("sandbox", "sandbox/e2e/x")).toBe(true);
    expect(matchesIgnoredFolder("sandbox", "sandbox2")).toBe(false);
    expect(matchesIgnoredFolder("sandbox", "a/sandbox")).toBe(false);
    expect(matchesIgnoredFolder("a/b", "a/b/c")).toBe(true);
    expect(matchesIgnoredFolder("a/b", "a")).toBe(false);
  });

  it("never ignores the root itself", () => {
    expect(matchesIgnoredFolder("**", "")).toBe(false);
    expect(isIgnoredByAny("", ["**/x", "x"])).toBe(false);
  });

  it("** matches any depth, zero levels included", () => {
    expect(matchesIgnoredFolder("**/sandbox", "sandbox")).toBe(true);
    expect(matchesIgnoredFolder("**/sandbox", "sandbox/e2e")).toBe(true);
    expect(matchesIgnoredFolder("**/sandbox", ".claude/worktrees/fb-1/sandbox/e2e/x")).toBe(true);
    expect(matchesIgnoredFolder("**/sandbox", "a/sandbox2")).toBe(false);
    expect(matchesIgnoredFolder("**/sandbox", "a/b")).toBe(false);
    expect(matchesIgnoredFolder("a/**/c", "a/c")).toBe(true);
    expect(matchesIgnoredFolder("a/**/c", "a/x/y/c/d")).toBe(true);
    expect(matchesIgnoredFolder("a/**/c", "b/c")).toBe(false);
  });

  it("* is exactly one folder level", () => {
    expect(
      matchesIgnoredFolder(".claude/worktrees/*/sandbox", ".claude/worktrees/fb-1/sandbox/e2e"),
    ).toBe(true);
    expect(matchesIgnoredFolder(".claude/worktrees/*/sandbox", ".claude/worktrees/sandbox")).toBe(
      false,
    );
    expect(
      matchesIgnoredFolder(".claude/worktrees/*/sandbox", ".claude/worktrees/a/b/sandbox"),
    ).toBe(false);
    expect(matchesIgnoredFolder("*", "a")).toBe(true);
    expect(matchesIgnoredFolder("*/x", "a/b/x")).toBe(false);
  });

  it("matches whole segments, with * inside a segment", () => {
    expect(matchesIgnoredFolder("sand*", "sandbox/a")).toBe(true);
    expect(matchesIgnoredFolder("sand*", "sand")).toBe(true);
    expect(matchesIgnoredFolder("sand*", "xsandbox")).toBe(false);
    expect(matchesIgnoredFolder("*box", "a/sandbox")).toBe(false);
    expect(matchesIgnoredFolder("**/*box", "a/sandbox")).toBe(true);
    expect(matchesIgnoredFolder("a.b*", "a.bc")).toBe(true);
    expect(matchesIgnoredFolder("a.b*", "axbc")).toBe(false);
  });

  it("a plain entry under worktrees hides all of them", () => {
    expect(matchesIgnoredFolder(".claude/worktrees", ".claude/worktrees/fb/sandbox")).toBe(true);
  });
});

describe("isIgnoredByAny", () => {
  it("is true when any entry matches", () => {
    expect(isIgnoredByAny("a/sandbox", ["x", "**/sandbox"])).toBe(true);
    expect(isIgnoredByAny("a/other", ["x", "**/sandbox"])).toBe(false);
    expect(isIgnoredByAny("a", [])).toBe(false);
  });
});
