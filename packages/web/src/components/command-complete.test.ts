/** FB-24: the autocomplete's filter, order and key rules (synthetic commands only). */
import type { SessionCommand } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  applyCommand,
  commandToken,
  insertedText,
  isAtMessageStart,
  MENU_MAX,
  matchCommands,
  menuKey,
  offeredCommands,
} from "./command-complete.ts";

const c = (name: string, extra: Partial<SessionCommand> = {}): SessionCommand => ({
  name,
  description: "",
  kind: "other",
  ...extra,
});

const tok = (text: string, at = text.length, to = at) => commandToken(text, at, to);

describe("commandToken", () => {
  it("finds a command at the start, with the typed name up to the caret", () => {
    expect(tok("/")).toEqual({ start: 0, end: 1, query: "" });
    expect(tok("/rev")).toEqual({ start: 0, end: 4, query: "rev" });
    expect(tok("")).toBeNull();
  });

  it("finds a command in the middle, at the end and after a new line", () => {
    expect(tok("please /rev")).toEqual({ start: 7, end: 11, query: "rev" });
    expect(tok("a\n/rev")).toEqual({ start: 2, end: 6, query: "rev" });
    expect(tok("a /x b", 4)).toEqual({ start: 2, end: 4, query: "x" });
  });

  it("closes after whitespace, so the next word is not a command", () => {
    expect(tok("/rev ")).toBeNull();
    expect(tok("/rev x")).toBeNull();
    expect(tok("/a\nb")).toBeNull();
  });

  it("takes the word under the caret and replaces it to its end", () => {
    expect(tok("say /review now", 8)).toEqual({ start: 4, end: 11, query: "rev" });
    expect(tok("/a /b", 5)).toEqual({ start: 3, end: 5, query: "b" });
    expect(tok("/a /b", 2)).toEqual({ start: 0, end: 2, query: "a" });
    expect(tok("/a /b", 4)).toEqual({ start: 3, end: 5, query: "" });
    expect(tok("/a /b", 3)).toBeNull();
  });

  it("opens nothing for text with a slash inside a word, URLs and paths", () => {
    expect(tok("і/або")).toBeNull();
    expect(tok("see https://example.test/x")).toBeNull();
    expect(tok("open /Users/x")).toBeNull();
    expect(tok("open /Users", 11)).toEqual({ start: 5, end: 11, query: "Users" });
    expect(tok("open /Users/x", 8)).toBeNull();
    expect(tok("a/b")).toBeNull();
  });

  it("needs a collapsed selection", () => {
    expect(tok("/rev", 1, 3)).toBeNull();
    expect(commandToken("/rev", 9, 9)).toBeNull();
  });
});

describe("isAtMessageStart", () => {
  it("is true only with whitespace before the token", () => {
    expect(isAtMessageStart("  \n/x", { start: 3 })).toBe(true);
    expect(isAtMessageStart("a /x", { start: 2 })).toBe(false);
  });
});

describe("offeredCommands", () => {
  const list = [
    c("compact", { startOnly: true }),
    c("simplify"),
    c("exit", { terminalOnly: true }),
  ];
  it("offers everything at the start of the message", () => {
    expect(offeredCommands(list, "", false, true)).toHaveLength(3);
  });
  it("leaves out start-only and terminal-only ones elsewhere", () => {
    expect(offeredCommands(list, "", false, false).map((x) => x.name)).toEqual(["simplify"]);
  });
  it("still hides terminal-only ones on the phone at the start", () => {
    expect(offeredCommands(list, "", true, true).map((x) => x.name)).toEqual([
      "compact",
      "simplify",
    ]);
  });
});

describe("applyCommand", () => {
  it("replaces only the token, keeps both sides, adds a space and puts the caret after it", () => {
    const text = "please /re and then";
    const token = commandToken(text, 10, 10);
    if (!token) throw new Error("no token");
    // The word ends at the space, so the existing space is reused.
    expect(applyCommand(text, token, { name: "review" })).toEqual({
      text: "please /review and then",
      caret: 15,
    });
  });
  it("adds one space at the end of the text and before a non-space tail", () => {
    expect(applyCommand("a /r", { start: 2, end: 4 }, { name: "review" })).toEqual({
      text: "a /review ",
      caret: 10,
    });
    expect(applyCommand("/r)", { start: 0, end: 3 }, { name: "x" })).toEqual({
      text: "/x ",
      caret: 3,
    });
  });
  it("does not skip a new line and keeps the caret after the name", () => {
    expect(applyCommand("/r\nnext", { start: 0, end: 2 }, { name: "x" })).toEqual({
      text: "/x\nnext",
      caret: 2,
    });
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
  it("is the name with a slash", () => {
    expect(insertedText({ name: "review" })).toBe("/review");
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
