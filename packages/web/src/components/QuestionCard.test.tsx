import type { ConversationItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuestionCard } from "./QuestionCard.tsx";

const call: ConversationItem = {
  itemId: "a1:0",
  kind: "question",
  at: null,
  agentId: null,
  parentToolUseId: null,
  cut: false,
  question: {
    toolUseId: "t1",
    state: "waiting",
    answers: [],
    questions: [
      {
        question: "Which parts to ship?",
        header: "Parts",
        multiSelect: true,
        options: [
          { label: "API", description: "Server side" },
          { label: "Docs", description: "Text" },
        ],
      },
    ],
  },
};

const html = (outcome?: Parameters<typeof QuestionCard>[0]["outcome"]) =>
  renderToStaticMarkup(<QuestionCard item={call} outcome={outcome} time={null} />);

describe("QuestionCard (FB-85)", () => {
  it("shows the waiting question in full with the options folded away", () => {
    const out = html();
    expect(out).toContain("Which parts to ship?");
    expect(out).toContain('data-state="waiting"');
    expect(out).toContain("чекає відповіді");
    expect(out).toMatch(/<details class="question-options">/);
    expect(out).not.toContain("question-chosen");
  });

  it("shows the chosen options and where the answer came from", () => {
    const out = html({
      state: "answered",
      answers: [{ question: "Which parts to ship?", answer: "API, Docs" }],
      answeredAt: "hub",
      cut: false,
    });
    expect(out).toContain('data-state="answered"');
    expect(out.match(/question-chosen/g)).toHaveLength(2);
    expect(out).toContain("відповідь у хабі");
    expect(out).toContain('class="question-picked"');
  });

  it("shows the user's own text for Other, and a declined question", () => {
    const other = html({
      state: "answered",
      answers: [{ question: "Which parts to ship?", answer: "Only the changelog" }],
      answeredAt: "elsewhere",
      cut: false,
    });
    expect(other).toContain("Інше");
    expect(other).toContain("Only the changelog");
    expect(other).toContain("відповідь поза хабом");
    const declined = html({ state: "declined", answers: [], answeredAt: null, cut: false });
    expect(declined).toContain("відхилено");
    expect(declined).toContain("Питання відхилено");
  });

  it("shows answers alone when the call is not held", () => {
    const result: ConversationItem = {
      ...call,
      question: {
        toolUseId: "t1",
        state: "answered",
        questions: [],
        answers: [{ question: "Colour?", answer: "Red" }],
      },
    };
    const out = renderToStaticMarkup(
      <QuestionCard item={result} outcome={undefined} time={null} />,
    );
    expect(out).toContain("Colour?");
    expect(out).toContain("Red");
    expect(out).not.toContain("question-options");
  });

  const done = (over: Partial<NonNullable<Parameters<typeof QuestionCard>[0]["outcome"]>>) => ({
    state: "answered" as const,
    answers: [],
    answeredAt: null,
    cut: false,
    ...over,
  });

  it("shows the chosen option with the user's notes as their own text, without any preview", () => {
    const out = html(
      done({
        answers: [{ question: "Which parts to ship?", answer: "API", notes: "only the v2 routes" }],
      }),
    );
    expect(out).toContain("Нотатки");
    expect(out).toContain("only the v2 routes");
    expect(out).toContain('class="question-picked"');
  });

  it("shows a skipped question, and no-answer for one left out of an answered card", () => {
    const skipped = html(
      done({ answers: [{ question: "Which parts to ship?", answer: "", skipped: true }] }),
    );
    expect(skipped).toContain("Пропущено");
    const two: ConversationItem = {
      ...call,
      question: {
        ...(call.question as NonNullable<ConversationItem["question"]>),
        questions: [
          ...(call.question?.questions ?? []),
          { question: "Colour?", header: "Colour", multiSelect: false, options: [] },
        ],
      },
    };
    const out = renderToStaticMarkup(
      <QuestionCard
        item={two}
        outcome={done({ answers: [{ question: "Colour?", answer: "Red" }] })}
        time={null}
      />,
    );
    expect(out).toContain("Без відповіді.");
    // Free text instead of pairs: no per-question "no answer" line.
    expect(html(done({ note: "Let us talk first." }))).not.toContain("Без відповіді.");
  });

  it("shows a raw answer text, and the more-questions and away forms without claiming a choice", () => {
    expect(html(done({ note: "Let us talk first." }))).toContain("Let us talk first.");
    const more = html(done({ mode: "more_questions", note: "ask about money" }));
    expect(more).toContain("просить ще питань");
    expect(more).toContain("ask about money");
    const away = html(done({ mode: "no_response", note: "No response after 120s" }));
    expect(away).toContain("немає відповіді");
    expect(away).toContain("question-chip-declined");
  });

  it("a call with no result says no answer when the conversation has moved on", () => {
    const stale = renderToStaticMarkup(
      <QuestionCard item={call} outcome={undefined} stale time={null} />,
    );
    expect(stale).toContain('data-state="stale"');
    expect(stale).toContain("без відповіді");
    expect(stale).not.toContain("чекає відповіді");
  });

  it("renders the cut tag and does not indent the header tag", () => {
    expect(html(done({ cut: true }))).toMatch(/class="tag">обрізано</);
    expect(html()).toContain('class="tag question-header"');
  });
});
