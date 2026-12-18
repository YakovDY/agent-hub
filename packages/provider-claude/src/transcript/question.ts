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

/**
 * What the provider keeps of one asked question to read its answer: the client's (cut) ask, the
 * question's full text (the result carries it uncut) and the options' previews (the result repeats
 * the chosen one). The full text and the previews never go to the client.
 */
export interface QuestionSource {
  ask: ConversationQuestionAsk;
  full: string;
  previews: string[];
}

/** The questions of a call's input, or null when the input is not a question list. */
export function parseQuestionInput(
  input: unknown,
): { questions: ConversationQuestionAsk[]; sources: QuestionSource[]; cut: boolean } | null {
  if (!isObject(input) || !Array.isArray(input.questions)) return null;
  const c = new Cutter();
  const field = (value: unknown): string =>
    typeof value === "string" ? c.to(value, FIELD_BYTES) : "";
  const questions: ConversationQuestionAsk[] = [];
  const sources: QuestionSource[] = [];
  for (const raw of input.questions) {
    if (!isObject(raw) || typeof raw.question !== "string") continue;
    if (questions.length >= MAX_QUESTIONS) {
      c.cut = true;
      break;
    }
    const options = Array.isArray(raw.options) ? raw.options : [];
    if (options.length > MAX_OPTIONS) c.cut = true;
    const previews = options.flatMap((option) =>
      isObject(option) && typeof option.preview === "string" && option.preview !== ""
        ? [option.preview]
        : [],
    );
    const ask: ConversationQuestionAsk = {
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
    };
    questions.push(ask);
    sources.push({ ask, full: raw.question, previews });
  }
  if (questions.length === 0) return null;
  return { questions, sources, cut: c.cut };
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
function readPair(
  rest: string,
  previews: readonly string[],
): { answer: string; notes: string | null } {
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
  const PREVIEW = " selected preview:\n";
  if (after.startsWith(PREVIEW)) {
    // The preview is the call's own text: strip that exact string, so a " notes: " inside it is not
    // read as the user's notes.
    const body = after.slice(PREVIEW.length);
    const known = [...previews]
      .sort((a, b) => b.length - a.length)
      .find(
        (p) =>
          body.startsWith(p) && (body.length === p.length || body.startsWith(" notes: ", p.length)),
      );
    if (known !== undefined) {
      const tail = body.slice(known.length);
      notes = tail.startsWith(" notes: ") ? tail.slice(" notes: ".length) : null;
    } else {
      const at = after.indexOf(" notes: ");
      notes = at >= 0 ? after.slice(at + " notes: ".length) : null;
    }
  } else if (after.startsWith(" notes: ")) {
    notes = after.slice(" notes: ".length);
  }
  return { answer, notes };
}

/** The first place at or after `from` where `marker` starts a pair: the list start or right after ", ". */
function findPair(text: string, marker: string, from: number): number {
  let at = text.indexOf(marker, from);
  while (at >= 0) {
    if (at === 0 || text.slice(Math.max(0, at - 2), at) === ", ") return at;
    at = text.indexOf(marker, at + 1);
  }
  return -1;
}

/**
 * The pairs of a result, matched to the known questions by their position in the text. Claude Code
 * writes the pairs in the question order, so the questions are searched in that order, each only at
 * the start of the list or right after ", " (typed text that looks like a pair is not one). A
 * question the user left out simply has no pair; the generic pattern is used only when no known
 * question is found (or the call is unknown).
 */
function parsePairs(
  text: string,
  sources: readonly QuestionSource[] | null,
  c: Cutter,
): ConversationQuestionAnswer[] {
  const limit = CONVERSATION_LIMITS.textBytes;
  const make = (question: string, answer: string, notes: string | null) => ({
    question,
    answer: c.to(answer, limit),
    ...(notes !== null && notes !== "" ? { notes: c.to(notes, limit) } : {}),
  });
  if (sources !== null) {
    const found: Array<Segment & { source: QuestionSource; head: number }> = [];
    let cursor = 0;
    sources.forEach((source, index) => {
      const marks = [`"${source.full}"="`, `"${source.full}"=${NO_OPTION}`]
        .map((m) => findPair(text, m, cursor))
        .filter((i) => i >= 0);
      if (marks.length > 0) {
        const start = Math.min(...marks);
        const head = source.full.length + 3;
        found.push({ source, index, start, head });
        cursor = start + head;
      }
    });
    if (found.length > 0) {
      return found.map((entry, k) => {
        const from = entry.start + entry.head;
        let chunk = text.slice(from, found[k + 1]?.start ?? text.length);
        if (k + 1 < found.length) chunk = chunk.replace(/,\s*$/, "");
        const { answer, notes } = readPair(chunk, entry.source.previews);
        return make(entry.source.ask.question, answer, notes);
      });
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
  sources: readonly QuestionSource[] | null,
): ParsedQuestionResult {
  const asks = sources === null ? null : sources.map((source) => source.ask);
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
  const answers = parsePairs(pairsText, sources, c);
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
