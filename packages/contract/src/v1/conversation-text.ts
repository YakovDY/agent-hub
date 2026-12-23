/**
 * Text Claude Code injects as a user message, not typed by the user: its own tags (task
 * notifications, system reminders, slash-command and local-command echoes, shell echoes, hook
 * output, agent messages) and the summary that opens a compacted session. One rule shared by
 * the core (outline, search) and the web client (display).
 */
export const INJECTED_TAGS = [
  "task-notification",
  "system-reminder",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "local-command-stderr",
  "local-command-caveat",
  "bash-input",
  "bash-stdout",
  "bash-stderr",
  "user-prompt-submit-hook",
  "agent-message",
] as const;

export const COMPACTION_SUMMARY_PREFIX =
  "This session is being continued from a previous conversation";

/**
 * How every message of the session guard opens (`scripts/guard/lib/messages.mjs`, FB-113); a test
 * holds the script to it.
 */
export const GUARD_MESSAGE_PREFIX = "[agent-hub session guard]";

const INJECTED_TEXT = new RegExp(`^<(${INJECTED_TAGS.join("|")})[\\s>/]`);

/**
 * A report that starts a turn opens with this line before the tag (FB-3 follow-up). The rule is
 * the fallback for records without `origin.kind: "peer"`: the line exactly, then the tag.
 */
const PEER_INTRO = /^Another Claude session sent a message:\r?\n[ \t]*<agent-message[\s>/]/;

/** The injected tag the (trimmed) text opens with, or null for text a person wrote. */
export function injectedTag(text: string): string | null {
  const trimmed = text.trimStart();
  if (PEER_INTRO.test(trimmed)) return "agent-message";
  return INJECTED_TEXT.exec(trimmed)?.[1] ?? null;
}
