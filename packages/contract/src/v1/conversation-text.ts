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

const INJECTED_TEXT = new RegExp(`^<(${INJECTED_TAGS.join("|")})[\\s>/]`);

/** The injected tag the (trimmed) text opens with, or null for text a person wrote. */
export function injectedTag(text: string): string | null {
  return INJECTED_TEXT.exec(text.trimStart())?.[1] ?? null;
}
