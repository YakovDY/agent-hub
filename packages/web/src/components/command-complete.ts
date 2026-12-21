/**
 * Pure rules of the composer's command autocomplete (FB-24): when the menu applies, how the
 * commands are filtered and ordered, and what a key does. No DOM, so they are unit-tested.
 */
import type { SessionCommand } from "@agent-hub/contract";

/** Most entries shown at once. */
export const MENU_MAX = 50;

/** A command token in a text: `start` is the `/`, `end` the end of its word. */
export interface CommandToken {
  start: number;
  end: number;
  /** The typed name up to the caret (after the `/`). */
  query: string;
}

/**
 * FB-100: the command word at the caret. A `/` at the start of the text or right after
 * whitespace (new lines included), then no whitespace and no second `/` up to the caret. The
 * token runs on to the end of that word (past the caret). Null for a range selection, a caret
 * outside such a word, and "і/або", `https://…`, `/Users/x`.
 */
export function commandToken(text: string, selStart: number, selEnd: number): CommandToken | null {
  if (selStart !== selEnd || selStart < 0 || selStart > text.length) return null;
  let i = selStart;
  while (i > 0 && !/\s/.test(text.charAt(i - 1)) && text.charAt(i - 1) !== "/") i--;
  if (i === 0 || text.charAt(i - 1) !== "/") return null;
  const start = i - 1;
  if (start > 0 && !/\s/.test(text.charAt(start - 1))) return null;
  let end = selStart;
  while (end < text.length && !/\s/.test(text.charAt(end))) {
    // A second slash ends the word: `/Users/x` is a path, not a command.
    if (text.charAt(end) === "/") return null;
    end++;
  }
  return { start, end, query: text.slice(start + 1, selStart) };
}

/** True when only whitespace precedes the token: the message starts with the command. */
export function isAtMessageStart(text: string, token: Pick<CommandToken, "start">): boolean {
  return text.slice(0, token.start).trim() === "";
}

/**
 * The commands matching `query` as `matchCommands` does, but away from the start of a message
 * entries marked `startOnly` (and, always, `terminalOnly` ones on the phone) are left out.
 */
export function offeredCommands(
  commands: readonly SessionCommand[],
  query: string,
  hideTerminalOnly: boolean,
  atStart: boolean,
): SessionCommand[] {
  const pool = atStart
    ? commands
    : commands.filter((c) => c.startOnly !== true && c.terminalOnly !== true);
  return matchCommands(pool, query, hideTerminalOnly);
}

/**
 * The commands matching `query` (case-insensitive): names that start with it first, then names
 * that contain it, each group in the given order; an empty query lists all. `terminalOnly`
 * entries are dropped when `hideTerminalOnly` (the phone).
 */
export function matchCommands(
  commands: readonly SessionCommand[],
  query: string,
  hideTerminalOnly: boolean,
): SessionCommand[] {
  const needle = query.toLowerCase();
  const prefix: SessionCommand[] = [];
  const inside: SessionCommand[] = [];
  for (const command of commands) {
    if (hideTerminalOnly && command.terminalOnly === true) continue;
    const name = command.name.toLowerCase();
    if (name.startsWith(needle)) prefix.push(command);
    else if (name.includes(needle)) inside.push(command);
  }
  return [...prefix, ...inside].slice(0, MENU_MAX);
}

/** The text `/name` the token is replaced with (the space after it is added by `applyCommand`). */
export function insertedText(command: Pick<SessionCommand, "name">): string {
  return `/${command.name}`;
}

/**
 * The text and caret after choosing `command` for `token`: only the token is replaced, both
 * sides stay, one space follows unless whitespace already does, and the caret lands after it.
 */
export function applyCommand(
  text: string,
  token: Pick<CommandToken, "start" | "end">,
  command: Pick<SessionCommand, "name">,
): { text: string; caret: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const word = insertedText(command);
  const gap = after === "" || !/^\s/.test(after) ? " " : "";
  const caret = before.length + word.length + (gap === " " ? 1 : after.charAt(0) === " " ? 1 : 0);
  return { text: before + word + gap + after, caret };
}

export type MenuAction =
  | { kind: "move"; index: number }
  | { kind: "insert"; index: number }
  | { kind: "close" };

/**
 * What a key does while the menu is open with `count` entries and `index` active: ↑/↓ move
 * (wrapping), Enter and Tab (not Shift+Tab) insert the active one, Esc closes. Anything else
 * (or an empty menu) is left to the textarea: null.
 */
export function menuKey(
  state: { count: number; index: number },
  key: string,
  shiftKey = false,
): MenuAction | null {
  const { count, index } = state;
  if (key === "Escape") return { kind: "close" };
  if (count === 0) return null;
  if (key === "ArrowDown") return { kind: "move", index: (index + 1) % count };
  if (key === "ArrowUp") return { kind: "move", index: (index - 1 + count) % count };
  if (key === "Enter" || (key === "Tab" && !shiftKey)) return { kind: "insert", index };
  return null;
}
