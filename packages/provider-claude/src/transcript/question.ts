/**
 * FB-85: Claude's `AskUserQuestion` tool in the transcript, mapped to the hub's `question` item.
 * The SDK's session messages carry no `toolUseResult`, so an answer is read from the result's
 * text. The forms below are the ones Claude Code's own result builder
 * (`mapToolResultToToolResultBlockParam`, read in the CLI 2.1.333 and 2.1.352 binaries) writes:
 * - call: `tool_use AskUserQuestion {questions: [{question, header, multiSelect, options:
 *   [{label, description}]}]}`;
 * - pairs, joined by ", ": `"<q>"="<a>"`, or `"<q>"=(no option selected)`, each optionally
 *   followed by ` selected preview:\n<preview>` and ` notes: <notes>`. A question the user left
 *   unanswered, with no notes, has no pair at all. A multi-select answer lists its labels;
 *   "Other" is the user's own text;
 * - `The user answered: <pairs>. Read the answers carefully ...` (+ ` The user skipped question
 *   N, ...; a skip is not a yes.`), or, when every answer is one of the offered options, `Your
 *   questions have been answered: <pairs>. You can now continue with these answers in mind.`;
 * - `The user responded: <text>` (free text instead of pairs);
 * - `The user asked for more questions before you proceed. So far they answered: <pairs>. ...
 *   They also wrote: "<text>". Call AskUserQuestion again ...`;
 * - `No response after Ns ... the user may be away ...` (+ `\n\nBefore going idle the user had
 *   selected: <pairs>.`);
 * - `The user did not answer the questions.` and any error result: the only declined forms.
 * Any other non-error text of a known call is kept as a raw `note` and never reads as declined.
 */
import {
  CONVERSATION_LIMITS,
  type ConversationQuestion,
  type ConversationQuestionAnswer,
  type ConversationQuestionAsk,
} from "@agent-hub/contract";
import { cutUtf8 } from "./conversation.ts";

export const QUESTION_TOOL = "AskUserQuestion";

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 16;
const FIELD_BYTES = 2 * 1024;

const DID_NOT_ANSWER = "The user did not answer the questions.";
const NO_OPTION = "(no option selected)";
const ANSWERED = /^(?:The user answered:|Your questions have been answered:) /;
const RESPONDED = "The user responded: ";
const MORE = "The user asked for more questions";
const AWAY = "No response after ";
const SELECTED_BEFORE = "\n\nBefore going idle the user had selected: ";
const SKIPPED = /The user skipped ((?:question \d+(?:, )?)+); a skip is not a yes\.(?=\s*$)/;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cuts to `bytes` and records a cut. */
class Cutter {
  cut = false;
  to(value: string, bytes: number): string {
    const out = cutUtf8(value, bytes);
    if (out.cut) this.cut = true;
    return out.text;
  }
}

/** The questions of a call's input, or null when the input is not a question list. */
export function parseQuestionInput(
  input: unknown,
): { questions: ConversationQuestionAsk[]; cut: boolean } | null {
  if (!isObject(input) || !Array.isArray(input.questions)) return null;
  const c = new Cutter();
  const field = (value: unknown): string =>
    typeof value === "string" ? c.to(value, FIELD_BYTES) : "";
  const questions: ConversationQuestionAsk[] = [];
  for (const raw of input.questions) {
    if (!isObject(raw) || typeof raw.question !== "string") continue;
    if (questions.length >= MAX_QUESTIONS) {
      c.cut = true;
      break;
    }
    const options = Array.isArray(raw.options) ? raw.options : [];
    if (options.length > MAX_OPTIONS) c.cut = true;
    questions.push({
      question: field(raw.question),
      header: field(raw.header),
      multiSelect: raw.multiSelect === true,
      options: options
        .slice(0, MAX_OPTIONS)
        .flatMap((option) =>
          isObject(option) && typeof option.label === "string"
            ? [{ label: field(option.label), description: field(option.description) }]
            : [],
        ),
    });
  }
  if (questions.length === 0) return null;
  return { questions, cut: c.cut };
}

/** Whether a result's text is one of Claude Code's question forms (for a result whose call is unknown). */
export function looksLikeQuestionResult(result: string): boolean {
  return (
    ANSWERED.test(result) ||
    result.startsWith(RESPONDED) ||
    result.startsWith(MORE) ||
    result.startsWith(AWAY) ||
    result.trim() === DID_NOT_ANSWER
  );
}

interface Segment {
  index: number;
  start: number;
}

/** One pair's text after `"<q>"=`: the answer, and the notes (the preview dump is dropped). */
function readPair(rest: string): { answer: string; notes: string | null } {
  let answer = "";
  let after = "";
  if (rest.startsWith(NO_OPTION)) {
    after = rest.slice(NO_OPTION.length);
  } else if (rest.startsWith('"')) {
    const body = rest.slice(1);
    const marks = [`" selected preview:\n`, `" notes: `]
      .map((m) => body.indexOf(m))
      .filter((i) => i >= 0);
    if (marks.length > 0) {
      const end = Math.min(...marks);
      answer = body.slice(0, end);
      after = body.slice(end + 1);
    } else {
      answer = body.endsWith('"') ? body.slice(0, -1) : body;
    }
  }
  let notes: string | null = null;
  if (after.startsWith(" selected preview:\n")) {
    const at = after.indexOf(" notes: ");
    notes = at >= 0 ? after.slice(at + " notes: ".length) : null;
  } else if (after.startsWith(" notes: ")) {
    notes = after.slice(" notes: ".length);
  }
  return { answer, notes };
}

/**
 * The pairs of a result, matched to the known questions by their position in the text. A question
 * the user left out simply has no pair; the generic pattern is used only when no known question
 * is found (or the call is unknown).
 */
function parsePairs(
  text: string,
  asks: readonly ConversationQuestionAsk[] | null,
  c: Cutter,
): ConversationQuestionAnswer[] {
  const limit = CONVERSATION_LIMITS.textBytes;
  const make = (question: string, answer: string, notes: string | null) => ({
    question,
    answer: c.to(answer, limit),
    ...(notes !== null && notes !== "" ? { notes: c.to(notes, limit) } : {}),
  });
  if (asks !== null) {
    const found: Array<Segment & { ask: ConversationQuestionAsk }> = [];
    asks.forEach((ask, index) => {
      const marks = [`"${ask.question}"="`, `"${ask.question}"=${NO_OPTION}`]
        .map((m) => text.indexOf(m))
        .filter((i) => i >= 0);
      if (marks.length > 0) {
        const start = Math.min(...marks);
        found.push({ ask, index, start });
      }
    });
    if (found.length > 0) {
      found.sort((a, b) => a.start - b.start);
      return found
        .map((entry, k) => {
          const from = entry.start + entry.ask.question.length + 3;
          let chunk = text.slice(from, found[k + 1]?.start ?? text.length);
          if (k + 1 < found.length) chunk = chunk.replace(/,\s*$/, "");
          const { answer, notes } = readPair(chunk);
          return { index: entry.index, pair: make(entry.ask.question, answer, notes) };
        })
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.pair);
    }
  }
  const pairs: ConversationQuestionAnswer[] = [];
  for (const match of text.matchAll(/"([^"]*)"=(?:"([^"]*)"|\(no option selected\))/g)) {
    pairs.push(make(c.to(match[1] ?? "", FIELD_BYTES), match[2] ?? "", null));
  }
  return pairs;
}

export interface ParsedQuestionResult {
  state: "answered" | "declined";
  answers: ConversationQuestionAnswer[];
  note?: string;
  mode?: NonNullable<ConversationQuestion["mode"]>;
  cut: boolean;
}

/** Reads a question's tool result (see the forms in the header). Never claims `declined` for an unknown text. */
export function parseQuestionResult(
  result: string,
  isError: boolean,
  asks: readonly ConversationQuestionAsk[] | null,
): ParsedQuestionResult {
  const c = new Cutter();
  const limit = CONVERSATION_LIMITS.textBytes;
  const text = result.trim();
  if (isError || text === DID_NOT_ANSWER) {
    return { state: "declined", answers: [], cut: false };
  }
  let pairsText = "";
  let note: string | undefined;
  let mode: ParsedQuestionResult["mode"];
  let skippedText = text;
  let known = true;
  if (text.startsWith(RESPONDED)) {
    note = c.to(text.slice(RESPONDED.length), limit);
    return { state: "answered", answers: [], note, cut: c.cut };
  }
  if (text.startsWith(MORE)) {
    mode = "more_questions";
    let head = text.includes(" Call ") ? text.slice(0, text.lastIndexOf(" Call ")) : text;
    const wrote = /\sThey also wrote: "([\s\S]*)"\.$/.exec(head);
    if (wrote) {
      note = c.to(wrote[1] ?? "", limit);
      head = head.slice(0, wrote.index);
    }
    skippedText = head;
    head = head.replace(/ The user skipped [^;]*; a skip is not a yes\.$/, "");
    const mark = "So far they answered: ";
    const at = head.indexOf(mark);
    pairsText = at >= 0 ? head.slice(at + mark.length).replace(/\.$/, "") : "";
  } else if (text.startsWith(AWAY)) {
    mode = "no_response";
    const at = text.indexOf(SELECTED_BEFORE);
    note = c.to(at >= 0 ? text.slice(0, at) : text, limit);
    pairsText = at >= 0 ? text.slice(at + SELECTED_BEFORE.length).replace(/\.$/, "") : "";
  } else {
    const prefix = ANSWERED.exec(text)?.[0];
    if (prefix === undefined) {
      known = false;
    } else {
      const tail = Math.max(
        text.lastIndexOf(". Read the answers carefully"),
        text.lastIndexOf(". You can now continue"),
      );
      pairsText = text.slice(prefix.length, tail >= 0 ? tail : text.length);
    }
  }
  if (!known) {
    return { state: "answered", answers: [], note: c.to(text, limit), cut: c.cut };
  }
  const answers = parsePairs(pairsText, asks, c);
  const skipped = SKIPPED.exec(skippedText);
  if (skipped?.[1] && asks !== null) {
    for (const n of skipped[1].matchAll(/question (\d+)/g)) {
      const ask = asks[Number(n[1]) - 1];
      if (ask === undefined) continue;
      const existing = answers.find((a) => a.question === ask.question);
      if (existing) existing.skipped = true;
      else answers.push({ question: ask.question, answer: "", skipped: true });
    }
    const order = new Map(asks.map((ask, i) => [ask.question, i]));
    answers.sort((a, b) => (order.get(a.question) ?? 99) - (order.get(b.question) ?? 99));
  }
  if (answers.length === 0 && mode === undefined) {
    // An answered-looking text with nothing to read: keep it as the raw answer.
    return { state: "answered", answers: [], note: c.to(text, limit), cut: c.cut };
  }
  return {
    state: "answered",
    answers,
    ...(note !== undefined ? { note } : {}),
    ...(mode !== undefined ? { mode } : {}),
    cut: c.cut,
  };
}
