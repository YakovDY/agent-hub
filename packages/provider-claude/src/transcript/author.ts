/**
 * Who wrote a user text (FB-113, `ConversationItem.author`). Claude Code records several things as
 * user messages; this reads the markers `getSessionMessages` returns (`origin`, `isCompactSummary`,
 * `is_meta`, none of them in its type) and then the text's own opening. A record with no marker
 * and no known opening is what a person typed: Claude Code writes no marker on a typed prompt in
 * every version. A record marked as anything else, matching no rule, is unknown (null).
 */
import {
  COMPACTION_SUMMARY_PREFIX,
  type ConversationAuthor,
  GUARD_MESSAGE_PREFIX,
  injectedTag,
} from "@agent-hub/contract";

/** The tags of what a person typed as a command: a slash command's echo and a `!` command. */
const TYPED_TAGS: ReadonlySet<string> = new Set([
  "command-name",
  "command-message",
  "command-args",
  "bash-input",
]);

export interface RecordMarks {
  /** `origin.kind` of the record, null when it has none. */
  kind: string | null;
  subkind: string | null;
  compactSummary: boolean;
  meta: boolean;
}

export function recordMarks(source: Record<string, unknown>): RecordMarks {
  const origin =
    typeof source.origin === "object" && source.origin !== null
      ? (source.origin as Record<string, unknown>)
      : {};
  return {
    kind: typeof origin.kind === "string" ? origin.kind : null,
    subkind: typeof origin.subkind === "string" ? origin.subkind : null,
    compactSummary: source.isCompactSummary === true,
    meta: source.is_meta === true || source.isMeta === true || source.isSynthetic === true,
  };
}

/** `text` is null for an image or a document block. */
export function authorOf(
  text: string | null,
  origin: "agent" | "elsewhere" | "hub",
  marks: RecordMarks,
  statusAsk: boolean,
): ConversationAuthor | null {
  if (marks.kind === "peer") return "agent";
  if (marks.kind === "task-notification") {
    // Another of the user's sessions wrote it through `SendMessage`; the rest is the program.
    return marks.subkind === "peer-send-message" ? "agent" : "system";
  }
  if (marks.compactSummary || statusAsk) return "system";
  const unmarked = marks.kind === null || marks.kind === "human";
  if (text !== null) {
    const tag = injectedTag(text);
    if (tag === "agent-message") return "agent";
    if (tag !== null) {
      if (!TYPED_TAGS.has(tag)) return "system";
      return unmarked && !marks.meta ? "person" : null;
    }
    const start = text.trimStart();
    if (start.startsWith(COMPACTION_SUMMARY_PREFIX) || start.startsWith(GUARD_MESSAGE_PREFIX)) {
      return "system";
    }
  }
  if (origin === "agent") return "agent";
  if (!unmarked) return null;
  if (origin === "hub" || marks.kind === "human") return "person";
  return marks.meta ? null : "person";
}
