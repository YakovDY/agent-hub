/**
 * FB-85: `AskUserQuestion` calls and results mapped to `question` items. The shapes are the ones
 * read from real transcripts (Claude Code 2.1.3xx): a call is a `tool_use` with `input.questions`;
 * the answer is a `tool_result` whose text lists `"<question>"="<answer>"` pairs; a refusal is an
 * error result (or text with no pair). Texts here are invented.
 */
import { createHash } from "node:crypto";
import type { ConversationItem } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { isOutlineItem } from "../conversation.ts";
import { flatItems, mapMessages } from "./conversation.ts";
import { parseQuestionInput, parseQuestionResult } from "./question.ts";

type Raw = Record<string, unknown>;
const SESSION = "11111111-1111-4111-8111-111111111111";

const input = {
  questions: [
    {
      question: "Which colour should we use?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Red", description: "Warm" },
        { label: "Blue", description: "Cool" },
      ],
    },
    {
      question: "Which parts to ship?",
      header: "Parts",
      multiSelect: true,
      options: [
        { label: "API", description: "Server" },
        { label: "Web, mobile", description: "Clients" },
        { label: "Docs", description: "Text" },
      ],
    },
  ],
};

const call = (id = "toolu_q1", uuid = "a1"): Raw => ({
  type: "assistant",
  uuid,
  session_id: SESSION,
  parent_tool_use_id: null,
  message: {
    role: "assistant",
    content: [{ type: "tool_use", id, name: "AskUserQuestion", input }],
  },
});

const result = (
  content: unknown,
  opts: { id?: string; uuid?: string; error?: boolean } = {},
): Raw => ({
  type: "user",
  uuid: opts.uuid ?? "u1",
  session_id: SESSION,
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: opts.id ?? "toolu_q1",
        content,
        ...(opts.error ? { is_error: true } : {}),
      },
    ],
  },
});

const TAIL =
  "Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.";
const answeredText = (pairs: string) => `The user answered: ${pairs}. ${TAIL}`;

const items = (list: Raw[], options = {}): ConversationItem[] =>
  flatItems(mapMessages(list, options));

describe("question call and result items (FB-85)", () => {
  it("maps the call to one waiting item and not to a tool_call", () => {
    const [item, ...rest] = items([call()]);
    expect(rest).toEqual([]);
    expect(item?.kind).toBe("question");
    expect(item?.question).toMatchObject({ toolUseId: "toolu_q1", state: "waiting", answers: [] });
    expect(item?.question?.questions).toHaveLength(2);
    expect(item?.question?.questions[0]).toEqual({
      question: "Which colour should we use?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Red", description: "Warm" },
        { label: "Blue", description: "Cool" },
      ],
    });
    expect(item?.tool).toBeUndefined();
    expect(isOutlineItem(item as ConversationItem)).toBe(false);
  });

  it("maps an answered result to an answered item with the answers read by question text", () => {
    const text = answeredText(
      '"Which colour should we use?"="Red", "Which parts to ship?"="API, Web, mobile"',
    );
    const out = items([call(), result(text)]);
    expect(out.map((i) => i.kind)).toEqual(["question", "question"]);
    expect(out[1]?.question).toEqual({
      toolUseId: "toolu_q1",
      state: "answered",
      questions: [],
      answers: [
        { question: "Which colour should we use?", answer: "Red" },
        { question: "Which parts to ship?", answer: "API, Web, mobile" },
      ],
      answeredAt: null,
    });
  });

  it("reads the older wording and an answer with quotes in the user's own text", () => {
    const text =
      'Your questions have been answered: "Which colour should we use?"="He said "teal", maybe", "Which parts to ship?"="Docs". You can now continue with these answers in mind.';
    const out = items([call(), result(text)]);
    expect(out[1]?.question?.answers).toEqual([
      { question: "Which colour should we use?", answer: 'He said "teal", maybe' },
      { question: "Which parts to ship?", answer: "Docs" },
    ]);
  });

  it("maps an error result, or the did-not-answer text, to a declined item and nothing else", () => {
    const refused = items([call(), result("The user doesn't want to proceed.", { error: true })]);
    expect(refused[1]?.question).toMatchObject({ state: "declined", answers: [] });
    expect(refused.map((i) => i.kind)).toEqual(["question", "question"]);
    const none = items([call(), result("The user did not answer the questions.")]);
    expect(none[1]?.question).toMatchObject({ state: "declined", answers: [] });
  });

  it("leaves an unanswered call waiting (no result yet)", () => {
    expect(items([call()])[0]?.question?.state).toBe("waiting");
  });

  it("maps a result in a later, partial read through the remembered call, or by its text", () => {
    const memory = new Map();
    items([call()], { questionCalls: memory });
    expect([...memory.keys()]).toEqual(["toolu_q1"]);
    const text = answeredText('"Which colour should we use?"="Blue"');
    // Partial read: the call is not part of it; the memory still knows it.
    const later = items([result(text)], { questionCalls: memory });
    expect(later[0]?.question?.answers).toEqual([
      { question: "Which colour should we use?", answer: "Blue" },
    ]);
    // Without the memory the answered wording still marks it; a plain result stays a result.
    expect(items([result(text)])[0]?.kind).toBe("question");
    expect(items([result("done", { id: "toolu_other" })])[0]?.kind).toBe("tool_result");
    expect(items([result("The user doesn't want to proceed.", { error: true })])[0]?.kind).toBe(
      "tool_result",
    );
  });

  it("says where the answer came from when the lookup knows it, and survives a throwing lookup", () => {
    const text = answeredText('"Which colour should we use?"="Red"');
    const at = items([call(), result(text)], { answeredAt: () => "hub" });
    expect(at[1]?.question?.answeredAt).toBe("hub");
    const failing = items([call(), result(text)], {
      answeredAt: () => {
        throw new Error("store down");
      },
    });
    expect(failing[1]?.question?.answeredAt).toBeNull();
  });

  it("keeps a malformed call a plain tool_call", () => {
    const bad = call();
    ((bad.message as Raw).content as Raw[])[0] = {
      type: "tool_use",
      id: "toolu_q9",
      name: "AskUserQuestion",
      input: { questions: "nope" },
    };
    expect(items([bad])[0]?.kind).toBe("tool_call");
  });

  it("still marks a hub-origin text next to a question (origin logic untouched)", () => {
    const hash = createHash("sha256").update("hi", "utf8").digest("hex");
    const user: Raw = {
      type: "user",
      uuid: "h1",
      session_id: SESSION,
      parent_tool_use_id: null,
      message: { role: "user", content: "hi" },
    };
    const out = items([call(), user], { hubOrigin: { uuids: new Set(), hashes: new Set([hash]) } });
    expect(out[1]?.origin).toBe("hub");
  });
});

describe("question parsing", () => {
  it("reads the input and bounds it", () => {
    expect(parseQuestionInput({})).toBeNull();
    expect(parseQuestionInput({ questions: [{ nope: 1 }] })).toBeNull();
    const many = { questions: Array.from({ length: 12 }, (_, i) => ({ question: `q${i}` })) };
    expect(parseQuestionInput(many)).toMatchObject({ cut: true });
    expect(parseQuestionInput(many)?.questions).toHaveLength(8);
  });

  it("marks a cut when an option or a field is dropped or cut", () => {
    const opts = {
      questions: [
        { question: "q", options: Array.from({ length: 20 }, (_, i) => ({ label: `o${i}` })) },
      ],
    };
    expect(parseQuestionInput(opts)).toMatchObject({ cut: true });
    expect(parseQuestionInput({ questions: [{ question: "x".repeat(3000) }] })).toMatchObject({
      cut: true,
    });
    expect(parseQuestionInput(input)).toMatchObject({ cut: false });
  });
});

/** The exact forms of Claude Code's result builder (CLI 2.1.333 and 2.1.352). */
describe("question result forms (real builder text)", () => {
  const asks = parseQuestionInput(input)?.sources ?? [];
  const Q1 = "Which colour should we use?";
  const Q2 = "Which parts to ship?";
  const parse = (text: string, error = false) => parseQuestionResult(text, error, asks);

  it("a pair with a selected preview and notes: the answer is the label, the preview dump is dropped", () => {
    const r = parse(
      answeredText(
        `"${Q1}"="Red" selected preview:\n<div>big <b>mock-up</b>, "x"="y"</div> notes: make it softer, please`,
      ),
    );
    expect(r.state).toBe("answered");
    expect(r.answers).toEqual([{ question: Q1, answer: "Red", notes: "make it softer, please" }]);
    expect(JSON.stringify(r)).not.toContain("mock-up");
  });

  it("a preview without notes, and notes without an option selected", () => {
    expect(parse(answeredText(`"${Q1}"="Blue" selected preview:\n<p>hi</p>`)).answers).toEqual([
      { question: Q1, answer: "Blue" },
    ]);
    expect(
      parse(answeredText(`"${Q1}"=(no option selected) notes: neither, I want green`)).answers,
    ).toEqual([{ question: Q1, answer: "", notes: "neither, I want green" }]);
  });

  it("a skipped or left-out question does not break the others", () => {
    // Only the second question has a pair; the first was skipped (no pair, named in the tail).
    const r = parse(
      `The user answered: "${Q2}"="API, Docs". ${TAIL} The user skipped question 1; a skip is not a yes.`,
    );
    expect(r.answers).toEqual([
      { question: Q1, answer: "", skipped: true },
      { question: Q2, answer: "API, Docs" },
    ]);
    // A left-out question with no skip note: the found one is read by its position, not the regex.
    const left = parse(answeredText(`"${Q1}"="He said "hi", then left"`));
    expect(left.answers).toEqual([{ question: Q1, answer: 'He said "hi", then left' }]);
    const both = parse(answeredText(`"${Q1}"="Red", "${Q2}"="Docs" notes: later`));
    expect(both.answers).toEqual([
      { question: Q1, answer: "Red" },
      { question: Q2, answer: "Docs", notes: "later" },
    ]);
  });

  it("free text: The user responded", () => {
    const r = parse("The user responded: Let us talk about it first.");
    expect(r).toMatchObject({
      state: "answered",
      answers: [],
      note: "Let us talk about it first.",
    });
  });

  it("a request for more questions, with and without what the user wrote", () => {
    const text = `The user asked for more questions before you proceed. So far they answered: "${Q1}"="Red". The user skipped question 2; a skip is not a yes. They also wrote: "ask about money, too". Call AskUserQuestion again with follow-up questions that build on these answers (do not repeat these); do not start the task yet.`;
    expect(parse(text)).toMatchObject({
      state: "answered",
      mode: "more_questions",
      note: "ask about money, too",
      answers: [
        { question: Q1, answer: "Red" },
        { question: Q2, answer: "", skipped: true },
      ],
    });
    const bare = parse(
      "The user asked for more questions before answering. Call AskUserQuestion again now with further questions about this decision (do not repeat these); do not proceed with the task yet.",
    );
    expect(bare).toMatchObject({ state: "answered", mode: "more_questions", answers: [] });
  });

  it("no response (the user is away), with what was selected before", () => {
    const away =
      "No response after 120s \u2014 the user may be away from the keyboard. Make a safe choice.";
    expect(parse(away)).toMatchObject({ state: "answered", mode: "no_response", answers: [] });
    const picked = parse(`${away}\n\nBefore going idle the user had selected: "${Q1}"="Blue".`);
    expect(picked).toMatchObject({
      mode: "no_response",
      answers: [{ question: Q1, answer: "Blue" }],
    });
  });

  it("an unknown non-error text is kept raw and never declined", () => {
    expect(parse("Some future wording of the result.")).toMatchObject({
      state: "answered",
      answers: [],
      note: "Some future wording of the result.",
    });
    expect(parse("The user did not answer the questions.").state).toBe("declined");
    expect(parse("anything", true).state).toBe("declined");
  });

  it("the older wording, with a user's text that contains quotes", () => {
    const text = `Your questions have been answered: "${Q1}"="Red". You can now continue with these answers in mind.`;
    expect(parse(text).answers).toEqual([{ question: Q1, answer: "Red" }]);
  });

  it("cuts a very long answer at the text limit and says so", () => {
    const long = "x".repeat(70 * 1024);
    const r = parse(answeredText(`"${Q1}"="${long}"`));
    expect(r.cut).toBe(true);
    expect(r.answers[0]?.answer.length).toBeLessThanOrEqual(64 * 1024);
  });
});

describe("question result review fixes", () => {
  const ask = (question: string, previews: string[] = []) => ({
    questions: [
      {
        question,
        header: "H",
        multiSelect: false,
        options: [
          { label: "A", description: "a", ...(previews[0] ? { preview: previews[0] } : {}) },
        ],
      },
    ],
  });
  const sources = (...qs: string[]) =>
    parseQuestionInput({
      questions: qs.map((question) => ({ question, header: "H", options: [{ label: "A" }] })),
    })?.sources ?? [];

  it("a preview that contains ' notes: ' is not the user's notes; the preview never goes to the client", () => {
    const preview = "text notes: not mine";
    const parsed = parseQuestionInput(ask("Q?", [preview]));
    expect(JSON.stringify(parsed?.questions)).not.toContain(preview);
    const src = parsed?.sources ?? [];
    expect(
      parseQuestionResult(answeredText(`"Q?"="A" selected preview:\n${preview}`), false, src)
        .answers,
    ).toEqual([{ question: "Q?", answer: "A" }]);
    expect(
      parseQuestionResult(
        answeredText(`"Q?"="A" selected preview:\n${preview} notes: really mine`),
        false,
        src,
      ).answers,
    ).toEqual([{ question: "Q?", answer: "A", notes: "really mine" }]);
  });

  it("typed text that looks like the next pair is not split; pairs are read in question order", () => {
    const src = sources("Q1?", "Q2?");
    const typed = parseQuestionResult(
      answeredText(`"Q1?"="see "Q2?"="B" there", "Q2?"="A"`),
      false,
      src,
    );
    expect(typed.answers).toEqual([
      { question: "Q1?", answer: 'see "Q2?"="B" there' },
      { question: "Q2?", answer: "A" },
    ]);
  });

  it("a question longer than 2 KiB still finds its answer, with the cut question for the client", () => {
    const long = "L".repeat(3000);
    const parsed = parseQuestionInput({
      questions: [{ question: long, options: [{ label: "A" }] }],
    });
    expect(parsed?.cut).toBe(true);
    const r = parseQuestionResult(
      answeredText(`"${long}"="A" notes: kept`),
      false,
      parsed?.sources ?? null,
    );
    expect(r.answers).toHaveLength(1);
    expect(r.answers[0]).toMatchObject({ answer: "A", notes: "kept" });
    expect(r.answers[0]?.question).toBe(parsed?.questions[0]?.question);
    expect(r.answers[0]?.question.length).toBeLessThan(long.length);
  });
});
