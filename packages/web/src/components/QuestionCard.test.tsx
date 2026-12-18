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
    });
    expect(other).toContain("Інше");
    expect(other).toContain("Only the changelog");
    expect(other).toContain("відповідь поза хабом");
    const declined = html({ state: "declined", answers: [], answeredAt: null });
    expect(declined).toContain("без відповіді");
    expect(declined).toContain("Відповіді немає");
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
});
