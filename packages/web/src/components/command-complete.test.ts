/** FB-24: the autocomplete's filter, order and key rules (synthetic commands only). */
import type { SessionCommand } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  commandQuery,
  insertedText,
  MENU_MAX,
  matchCommands,
  menuKey,
} from "./command-complete.ts";

const c = (name: string, extra: Partial<SessionCommand> = {}): SessionCommand => ({
  name,
  description: "",
  kind: "other",
  ...extra,
});

describe("commandQuery", () => {
  it("applies to a leading slash with no whitespace yet", () => {
    expect(commandQuery("/")).toBe("");
    expect(commandQuery("/rev")).toBe("rev");
    expect(commandQuery("/rev ")).toBeNull();
    expect(commandQuery("/rev x")).toBeNull();
    expect(commandQuery("/a\nb")).toBeNull();
    expect(commandQuery("hello /rev")).toBeNull();
    expect(commandQuery("")).toBeNull();
  });
});

describe("matchCommands", () => {
  const list = [c("alpha-review"), c("review"), c("zeta"), c("Reviewer"), c("pre-review")];

  it("lists prefix matches first, then substring matches, each in the given order", () => {
    expect(matchCommands(list, "rev", false).map((x) => x.name)).toEqual([
      "review",
      "Reviewer",
      "alpha-review",
      "pre-review",
    ]);
  });

  it("is case-insensitive and lists everything for an empty query", () => {
    expect(matchCommands(list, "REVIEWER", false).map((x) => x.name)).toEqual(["Reviewer"]);
    expect(matchCommands(list, "", false)).toHaveLength(5);
    expect(matchCommands(list, "nothing", false)).toEqual([]);
  });

  it("hides terminal-only commands only when asked", () => {
    const mixed = [
      c("exit", { terminalOnly: true }),
      c("explain", { terminalOnly: false }),
      c("ex3"),
    ];
    expect(matchCommands(mixed, "ex", false)).toHaveLength(3);
    expect(matchCommands(mixed, "ex", true).map((x) => x.name)).toEqual(["explain", "ex3"]);
  });

  it("caps the menu", () => {
    const many = Array.from({ length: MENU_MAX + 30 }, (_, i) => c(`cmd-${i}`));
    expect(matchCommands(many, "cmd", false)).toHaveLength(MENU_MAX);
  });
});

describe("insertedText", () => {
  it("keeps a trailing space so arguments can follow", () => {
    expect(insertedText({ name: "review" })).toBe("/review ");
  });
});

describe("menuKey", () => {
  const state = { count: 3, index: 0 };
  it("moves with the arrows and wraps", () => {
    expect(menuKey(state, "ArrowDown")).toEqual({ kind: "move", index: 1 });
    expect(menuKey({ count: 3, index: 2 }, "ArrowDown")).toEqual({ kind: "move", index: 0 });
    expect(menuKey(state, "ArrowUp")).toEqual({ kind: "move", index: 2 });
  });

  it("inserts the active entry on Enter and Tab, not on Shift+Tab", () => {
    expect(menuKey({ count: 3, index: 1 }, "Enter")).toEqual({ kind: "insert", index: 1 });
    expect(menuKey({ count: 3, index: 1 }, "Tab")).toEqual({ kind: "insert", index: 1 });
    expect(menuKey(state, "Tab", true)).toBeNull();
  });

  it("closes on Escape, and leaves other keys and an empty menu to the textarea", () => {
    expect(menuKey(state, "Escape")).toEqual({ kind: "close" });
    expect(menuKey({ count: 0, index: 0 }, "Escape")).toEqual({ kind: "close" });
    expect(menuKey({ count: 0, index: 0 }, "Enter")).toBeNull();
    expect(menuKey(state, "a")).toBeNull();
  });
});
