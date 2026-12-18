/**
 * FB-85: Claude's `AskUserQuestion` tool in the transcript, mapped to the hub's `question` item.
 * Shapes (checked in real sessions, Claude Code 2.1.3xx; the SDK's session messages carry no
 * `toolUseResult`, so the answer is read from the result's text):
 * - call: `tool_use {name: "AskUserQuestion", input: {questions: [{question, header,
 *   multiSelect, options: [{label, description}]}]}}`;
 * - answered: a `tool_result` (not an error) whose text is `The user answered: "<q>"="<a>", ...
 *   Read the answers carefully ...` (older: `Your questions have been answered: "<q>"="<a>", ...
 *   You can now continue with these answers in mind.`); a multi-select answer lists the labels
 *   joined by ", "; "Other" is the user's own text;
 * - declined or interrupted: a `tool_result` that is an error, or one with no `"q"="a"` pair.
 */
import type { ConversationQuestionAnswer, ConversationQuestionAsk } from "@agent-hub/contract";
import { cutUtf8 } from "./conversation.ts";

export const QUESTION_TOOL = "AskUserQuestion";

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 16;
const FIELD_BYTES = 2 * 1024;
const ANSWER_BYTES = 4 * 1024;

const ANSWERED_PREFIX = /^(?:The user answered:|Your questions have been answered:)\s/;
const TAIL = /\.\s+(?:Read the answers carefully|You can now continue)/g;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string =>
  typeof value === "string" ? cutUtf8(value, FIELD_BYTES).text : "";

/** The questions of a call's input, or null when the input is not a question list. */
export function parseQuestionInput(input: unknown): {
  questions: ConversationQuestionAsk[];
  cut: boolean;
} | null {
  if (!isObject(input) || !Array.isArray(input.questions)) return null;
  const questions: ConversationQuestionAsk[] = [];
  for (const raw of input.questions.slice(0, MAX_QUESTIONS)) {
    if (!isObject(raw) || typeof raw.question !== "string") continue;
    const options = Array.isArray(raw.options) ? raw.options : [];
    questions.push({
      question: text(raw.question),
      header: text(raw.header),
      multiSelect: raw.multiSelect === true,
      options: options
        .slice(0, MAX_OPTIONS)
        .flatMap((option) =>
          isObject(option) && typeof option.label === "string"
            ? [{ label: text(option.label), description: text(option.description) }]
            : [],
        ),
    });
  }
  if (questions.length === 0) return null;
  const cut = input.questions.length > MAX_QUESTIONS;
  return { questions, cut };
}

/** Whether a result's text is Claude Code's "answered" message (for a result whose call is unknown). */
export function looksAnswered(result: string): boolean {
  return ANSWERED_PREFIX.test(result);
}

/** The text between the prefix and the tail sentence. */
function body(result: string): string {
  const start = ANSWERED_PREFIX.exec(result)?.[0].length ?? 0;
  let end = result.length;
  for (const match of result.matchAll(TAIL)) end = match.index;
  return result.slice(start, end);
}

/** The `"q"="a"` pairs of an answered result, by the known questions when given. */
export function parseQuestionAnswers(
  result: string,
  asks: readonly ConversationQuestionAsk[] | null,
): ConversationQuestionAnswer[] {
  const content = body(result);
  if (asks !== null && asks.length > 0) {
    const at = asks.map((ask) => content.indexOf(`"${ask.question}"="`));
    if (at.every((i) => i >= 0)) {
      const order = at.map((i, n) => ({ i, n })).sort((a, b) => a.i - b.i);
      const out: ConversationQuestionAnswer[] = [];
      for (let k = 0; k < order.length; k += 1) {
        const entry = order[k];
        const ask = asks[entry?.n ?? 0];
        if (entry === undefined || ask === undefined) continue;
        const from = entry.i + ask.question.length + 4;
        let to = order[k + 1]?.i ?? content.length;
        // The pair ends with `"`, then `, ` before the next pair.
        const chunk = content.slice(from, to);
        const trimmed = chunk.replace(/",\s*$/, "").replace(/"$/, "");
        to = from + trimmed.length;
        out.push({
          question: ask.question,
          answer: cutUtf8(content.slice(from, to), ANSWER_BYTES).text,
        });
      }
      return asks.flatMap((ask) => out.filter((a) => a.question === ask.question));
    }
  }
  const pairs: ConversationQuestionAnswer[] = [];
  for (const match of content.matchAll(/"([^"]*)"="([^"]*)"/g)) {
    pairs.push({
      question: cutUtf8(match[1] ?? "", FIELD_BYTES).text,
      answer: cutUtf8(match[2] ?? "", ANSWER_BYTES).text,
    });
  }
  return pairs;
}
