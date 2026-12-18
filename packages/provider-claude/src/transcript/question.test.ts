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
import { parseQuestionAnswers, parseQuestionInput } from "./question.ts";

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

  it("maps an error result, or an answer with no pair, to a declined item", () => {
    const refused = items([call(), result("The user doesn't want to proceed.", { error: true })]);
    expect(refused[1]?.question).toMatchObject({ state: "declined", answers: [] });
    expect(refused.map((i) => i.kind)).toEqual(["question", "question"]);
    const empty = items([call(), result("The user answered: . Read the answers carefully")]);
    expect(empty[1]?.question?.state).toBe("declined");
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

  it("reads pairs without the call too (generic form)", () => {
    expect(
      parseQuestionAnswers(
        'The user answered: "a b"="x", "c"="y z". Read the answers carefully',
        null,
      ),
    ).toEqual([
      { question: "a b", answer: "x" },
      { question: "c", answer: "y z" },
    ]);
  });
});
