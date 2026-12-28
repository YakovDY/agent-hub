/** FB-115: the message the agent proposes next, offered in the empty composer. */
import type { SessionSuggestion } from "@agent-hub/contract";

/** The text a field offers: only while it is exactly empty and can be written to. */
export function offeredSuggestion(
  suggestion: string | null | undefined,
  value: string,
  readOnly: boolean,
): string | null {
  return suggestion && value === "" && !readOnly ? suggestion : null;
}

export interface SuggestionKeyPress {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** An input method is composing: the key is its own. */
  isComposing?: boolean;
}

/**
 * What a key does while a suggestion is offered: Tab and → take it, Esc dismisses it. A key with
 * a modifier (Shift+Tab moves the focus) and any other key are left to the field: null.
 */
export function suggestionKey(press: SuggestionKeyPress): "take" | "dismiss" | null {
  if (press.isComposing || press.shiftKey || press.altKey || press.ctrlKey || press.metaKey) {
    return null;
  }
  if (press.key === "Tab" || press.key === "ArrowRight") return "take";
  return press.key === "Escape" ? "dismiss" : null;
}

/**
 * The session's suggestion as the composer may offer it: the provider makes suggestions, the
 * composer sends a message to a running session, nothing is on its way, and this one (by its
 * `at`) was not dismissed, taken or passed over by a sent message.
 */
export function composerSuggestion(
  suggestion: SessionSuggestion | null | undefined,
  state: {
    capable: boolean;
    mode: "message" | "continue" | "none";
    held: boolean;
    busy: boolean;
    hiddenAt: string | null;
  },
): string | null {
  const { capable, mode, held, busy, hiddenAt } = state;
  if (!suggestion || !capable || mode !== "message" || held || busy) return null;
  return suggestion.at === hiddenAt ? null : suggestion.text;
}

/** Per session, the `at` of the suggestion not to offer again; it outlives the composer. */
export const hiddenSuggestions = new Map<string, string>();
