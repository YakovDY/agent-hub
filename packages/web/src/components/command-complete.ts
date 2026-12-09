/**
 * Pure rules of the composer's command autocomplete (FB-24): when the menu applies, how the
 * commands are filtered and ordered, and what a key does. No DOM, so they are unit-tested.
 */
import type { SessionCommand } from "@agent-hub/contract";

/** Most entries shown at once. */
export const MENU_MAX = 50;

/**
 * The typed command name when the message is a `/` followed by no whitespace yet (so the user
 * is still choosing a command), else null.
 */
export function commandQuery(text: string): string | null {
  if (!text.startsWith("/")) return null;
  const rest = text.slice(1);
  return /\s/.test(rest) ? null : rest;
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

/** The message text after choosing a command: `/name` and a trailing space. */
export function insertedText(command: Pick<SessionCommand, "name">): string {
  return `/${command.name} `;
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
