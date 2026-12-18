/**
 * FB-3: how the conversation view groups items. Runs of consecutive actions (tool calls,
 * results, thinking, command echoes) fold into one "Actions" group; machine-injected notes
 * are dropped. Pure; the core's items are untouched.
 */
import { COMPACTION_SUMMARY_PREFIX, type ConversationItem, injectedTag } from "@agent-hub/contract";

/** Injected texts that are noise to the reader: not shown at all. */
const HIDDEN_TAGS: ReadonlySet<string> = new Set([
  "agent-message",
  "task-notification",
  "system-reminder",
  "user-prompt-submit-hook",
  "local-command-caveat",
]);

export type ItemClass = "message" | "action" | "hidden";

export function classifyItem(item: ConversationItem): ItemClass {
  switch (item.kind) {
    case "user_text": {
      if (item.statusAsk === true) return "hidden";
      const text = item.text ?? "";
      const tag = injectedTag(text);
      if (tag !== null) return HIDDEN_TAGS.has(tag) ? "hidden" : "action";
      return text.trimStart().startsWith(COMPACTION_SUMMARY_PREFIX) ? "action" : "message";
    }
    case "tool_call":
    case "tool_result":
    case "thinking":
    case "unrecognized":
      return "action";
    case "system_notice":
      return item.notice?.subtype === "interrupted" || item.notice?.subtype === "reply_not_saved"
        ? "message"
        : "action";
    default:
      return "message";
  }
}

export type ItemGroup =
  | { type: "item"; item: ConversationItem }
  | { type: "actions"; items: ConversationItem[] };

/** The items in order: hidden ones dropped, each run of actions one group. */
export function groupItems(items: readonly ConversationItem[]): ItemGroup[] {
  const groups: ItemGroup[] = [];
  let run: ConversationItem[] | null = null;
  for (const item of items) {
    const kind = classifyItem(item);
    if (kind === "hidden") continue;
    if (kind === "action") {
      if (run === null) {
        run = [];
        groups.push({ type: "actions", items: run });
      }
      run.push(item);
      continue;
    }
    run = null;
    groups.push({ type: "item", item });
  }
  return groups;
}
