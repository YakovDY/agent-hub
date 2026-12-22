/**
 * Claude Code's permission suggestions as the hub offers them (AD-54, user decision
 * 2026-12-01): only entries whose `destination` is `session`, each with an id and a label the
 * core builds. Every other destination (`localSettings`, `projectSettings`, `userSettings`,
 * `cliArg`, anything new) writes or names a rule outside the session and is never offered.
 * The chosen entry is sent back exactly as Claude Code sent it, so it is offered only when its
 * text names everything in it.
 */

import { ATTENTION_SUGGESTION_TEXT_MAX } from "@agent-hub/contract";

export type SuggestionScope = "edits" | "rules" | "dirs" | "mode" | "other";

/** A session-scope suggestion: its id, label, and the original object (memory only). */
export interface OfferedSuggestion {
  /** `sug_<index in the original suggestions array>`. */
  suggestionId: string;
  label: string;
  /** What kind of change it is, so clients can word it themselves (additive to API v1). */
  scope: SuggestionScope;
  /** The rule, directories, mode or type the suggestion names; `null` for all edits. */
  subject: string | null;
  /** The suggestion exactly as received; never stored, never logged. */
  suggestion: unknown;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function only(value: Json, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function ruleText(rule: unknown): string | null {
  if (!isObject(rule) || !only(rule, ["toolName", "ruleContent"])) return null;
  const tool = text(rule.toolName);
  if (tool === null) return null;
  if (rule.ruleContent === undefined) return tool;
  const content = text(rule.ruleContent);
  return content === null ? null : `${tool}(${content})`;
}

/** All of `list` as text; null when it is empty or has an entry that cannot be named. */
function named(list: unknown, name: (entry: unknown) => string | null): string | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const names = list.map(name);
  return names.some((entry) => entry === null) ? null : names.join(", ");
}

interface Described {
  label: string;
  scope: SuggestionScope;
  subject: string | null;
}

function describe(suggestion: Json): Described | null {
  const known = (keys: readonly string[]) => only(suggestion, ["type", "destination", ...keys]);
  switch (suggestion.type) {
    case "setMode": {
      const mode = text(suggestion.mode);
      if (mode === null || !known(["mode"])) return null;
      return mode === "acceptEdits"
        ? { label: "Allow all edits for this session", scope: "edits", subject: null }
        : { label: `Switch to ${mode} for this session`, scope: "mode", subject: mode };
    }
    case "addRules": {
      const rules = named(suggestion.rules, ruleText);
      if (rules === null || suggestion.behavior !== "allow" || !known(["rules", "behavior"])) {
        return null;
      }
      return { label: `Allow ${rules} for this session`, scope: "rules", subject: rules };
    }
    case "addDirectories": {
      const dirs = named(suggestion.directories, text);
      if (dirs === null || !known(["directories"])) return null;
      return { label: `Allow access to ${dirs} for this session`, scope: "dirs", subject: dirs };
    }
    default:
      return null;
  }
}

/**
 * The label plus the structured `scope` and `subject` the web words in its own language. The
 * text names everything the answer grants, or there is none (null): an entry of a type or shape
 * the hub cannot word in full, or one longer than a label may be, is never offered.
 */
export function describeSuggestion(suggestion: Json): Described | null {
  const described = describe(suggestion);
  return described === null || described.label.length > ATTENTION_SUGGESTION_TEXT_MAX
    ? null
    : described;
}

/** The session-scope entries of a `permission.request`'s `suggestions`, in their order. */
export function sessionSuggestions(suggestions: readonly unknown[] | null): OfferedSuggestion[] {
  if (suggestions === null) return [];
  const offered: OfferedSuggestion[] = [];
  suggestions.forEach((suggestion, index) => {
    if (!isObject(suggestion) || suggestion.destination !== "session") return;
    const described = describeSuggestion(suggestion);
    if (described === null) return;
    offered.push({ suggestionId: `sug_${index}`, ...described, suggestion });
  });
  return offered;
}
