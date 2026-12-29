/**
 * FB-3: how the conversation view groups items. Runs of consecutive actions (tool calls,
 * results, thinking, command echoes) fold into one "Actions" group; machine-injected notes
 * are dropped. Pure; the core's items are untouched.
 */
import {
  COMPACTION_SUMMARY_PREFIX,
  type ConversationItem,
  type ConversationQuestion,
  injectedTag,
  type TypedCommand,
  typedCommand,
} from "@agent-hub/contract";

/** Injected texts that are noise to the reader: not shown at all. */
const HIDDEN_TAGS: ReadonlySet<string> = new Set([
  "agent-message",
  "task-notification",
  "system-reminder",
  "user-prompt-submit-hook",
  "local-command-caveat",
]);

/** FB-132: the slash command or skill a person typed as this message; null for anything else. */
export function commandOf(item: ConversationItem): TypedCommand | null {
  if (item.kind !== "user_text" || item.author === "system" || item.author === "agent") return null;
  return typedCommand(item.text ?? "");
}

export type ItemClass = "message" | "action" | "hidden";

/** FB-85: how a held question card ends, by the call's `toolUseId`. */
export interface QuestionOutcome {
  state: "answered" | "declined";
  answers: ConversationQuestion["answers"];
  answeredAt: "hub" | "elsewhere" | null;
  note?: string | undefined;
  mode?: ConversationQuestion["mode"];
  cut: boolean;
}

/** FB-85: the question calls held, what ended each of them (the result's item, or a plain result), and the calls that can no longer be answered. */
export interface QuestionIndex {
  calls: ReadonlySet<string>;
  outcomes: ReadonlyMap<string, QuestionOutcome>;
  /**
   * Calls with no result that the conversation has moved past: the user wrote a later message, or
   * the session is not live. They show "no answer", not "waiting".
   */
  stale: ReadonlySet<string>;
}

export function indexQuestions(
  items: readonly ConversationItem[],
  options: { live?: boolean } = {},
): QuestionIndex {
  const calls = new Set<string>();
  for (const item of items) {
    if (item.kind === "question" && item.question && item.question.questions.length > 0) {
      calls.add(item.question.toolUseId);
    }
  }
  const outcomes = new Map<string, QuestionOutcome>();
  for (const item of items) {
    const q = item.question;
    if (item.kind === "question" && q && q.state !== "waiting") {
      outcomes.set(q.toolUseId, {
        state: q.state,
        answers: q.answers,
        answeredAt: q.answeredAt ?? null,
        note: q.note,
        mode: q.mode,
        cut: item.cut,
      });
    } else if (item.kind === "tool_result" && item.result && calls.has(item.result.toolUseId)) {
      // A result the mapping did not recognise as an answer: an error is a refusal.
      outcomes.set(item.result.toolUseId, {
        state: item.result.isError ? "declined" : "answered",
        answers: [],
        answeredAt: null,
        ...(item.result.isError ? {} : { note: item.result.summary }),
        cut: item.cut,
      });
    }
  }
  const stale = new Set<string>();
  const open = new Set<string>();
  for (const item of items) {
    const q = item.question;
    if (item.kind === "question" && q && q.questions.length > 0 && !outcomes.has(q.toolUseId)) {
      if (options.live === false) stale.add(q.toolUseId);
      else open.add(q.toolUseId);
    } else if (
      item.kind === "user_text" &&
      item.origin !== "agent" &&
      classifyItem(item) === "message"
    ) {
      for (const id of open) stale.add(id);
      open.clear();
    }
  }
  return { calls, outcomes, stale };
}

export function classifyItem(item: ConversationItem, questions?: QuestionIndex): ItemClass {
  switch (item.kind) {
    case "question":
      // The result's item is part of its call's card when the call is held.
      return item.question !== undefined &&
        item.question.questions.length === 0 &&
        questions?.calls.has(item.question.toolUseId) === true
        ? "hidden"
        : "message";
    case "tool_result":
      return item.result !== undefined && questions?.calls.has(item.result.toolUseId) === true
        ? "hidden"
        : "action";
    case "user_text": {
      if (item.statusAsk === true || item.peer === true) return "hidden";
      const text = item.text ?? "";
      if (commandOf(item) !== null) return "message";
      const tag = injectedTag(text);
      if (tag !== null) return HIDDEN_TAGS.has(tag) ? "hidden" : "action";
      return text.trimStart().startsWith(COMPACTION_SUMMARY_PREFIX) ? "action" : "message";
    }
    case "tool_call":
    case "thinking":
    case "unrecognized":
      return "action";
    case "system_notice":
      return item.notice?.subtype === "interrupted" ||
        item.notice?.subtype === "reply_not_saved" ||
        item.notice?.subtype === "compact_boundary"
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
  const questions = indexQuestions(items);
  for (const item of items) {
    const kind = classifyItem(item, questions);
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

/** The items the reader sees, in order: what `groupItems` does not drop (a hidden ask must not raise "new messages"). */
export function visibleItems(
  items: readonly ConversationItem[],
  questions: QuestionIndex = indexQuestions(items),
): ConversationItem[] {
  return items.filter((item) => classifyItem(item, questions) !== "hidden");
}
