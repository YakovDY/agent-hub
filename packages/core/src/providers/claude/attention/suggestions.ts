/**
 * Claude Code's permission suggestions as the hub offers them (AD-54, user decision
 * 2026-12-01): only entries whose `destination` is `session`, each with an id and a label the
 * core builds. Every other destination (`localSettings`, `projectSettings`, `userSettings`,
 * `cliArg`, anything new) writes or names a rule outside the session and is never offered.
 * The chosen entry is sent back exactly as Claude Code sent it.
 */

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

/** Labels are cut to this many characters (rule contents are agent-influenced text). */
const LABEL_MAX = 300;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function cut(label: string): string {
  return label.length <= LABEL_MAX ? label : `${label.slice(0, LABEL_MAX - 1)}…`;
}

function ruleText(rule: unknown): string | null {
  if (!isObject(rule)) return null;
  const tool = text(rule.toolName);
  if (tool === null) return null;
  const content = text(rule.ruleContent);
  return content === null ? tool : `${tool}(${content})`;
}

/** The English label of one session-scope suggestion (Design Notes of the story plan). */
export function suggestionLabel(suggestion: Json): string {
  return describeSuggestion(suggestion).label;
}

/** The label plus the structured `scope` and `subject` the web words in its own language. */
export function describeSuggestion(suggestion: Json): {
  label: string;
  scope: SuggestionScope;
  subject: string | null;
} {
  const type = text(suggestion.type) ?? "unknown";
  if (type === "setMode") {
    const mode = text(suggestion.mode) ?? "unknown";
    return mode === "acceptEdits"
      ? { label: "Allow all edits for this session", scope: "edits", subject: null }
      : {
          label: cut(`Switch to ${mode} for this session`),
          scope: "mode",
          subject: cut(mode),
        };
  }
  if (type === "addRules" && suggestion.behavior === "allow" && Array.isArray(suggestion.rules)) {
    const rules = suggestion.rules.map(ruleText).filter((rule) => rule !== null);
    if (rules.length > 0) {
      return {
        label: cut(`Allow ${rules.join(", ")} for this session`),
        scope: "rules",
        subject: cut(rules.join(", ")),
      };
    }
  }
  if (type === "addDirectories" && Array.isArray(suggestion.directories)) {
    const dirs = suggestion.directories.map(text).filter((dir) => dir !== null);
    if (dirs.length > 0) {
      return {
        label: cut(`Allow access to ${dirs.join(", ")} for this session`),
        scope: "dirs",
        subject: cut(dirs.join(", ")),
      };
    }
  }
  return { label: cut(`Apply for this session: ${type}`), scope: "other", subject: cut(type) };
}

/** The session-scope entries of a `permission.request`'s `suggestions`, in their order. */
export function sessionSuggestions(suggestions: readonly unknown[] | null): OfferedSuggestion[] {
  if (suggestions === null) return [];
  const offered: OfferedSuggestion[] = [];
  suggestions.forEach((suggestion, index) => {
    if (!isObject(suggestion) || suggestion.destination !== "session") return;
    offered.push({ suggestionId: `sug_${index}`, ...describeSuggestion(suggestion), suggestion });
  });
  return offered;
}
