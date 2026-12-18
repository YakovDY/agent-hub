import { describe, expect, it } from "vitest";
import { resolveQuestion } from "./question-answers.ts";
import type { ConversationQuestionAsk } from "./steer.ts";

const single: ConversationQuestionAsk = {
  question: "Colour?",
  header: "Colour",
  multiSelect: false,
  options: [
    { label: "Red", description: "" },
    { label: "Blue", description: "" },
  ],
};
const multi: ConversationQuestionAsk = {
  question: "Parts?",
  header: "Parts",
  multiSelect: true,
  options: [
    { label: "API", description: "" },
    { label: "Web, mobile", description: "" },
    { label: "Docs", description: "" },
  ],
};

describe("resolveQuestion (FB-85)", () => {
  it("picks the chosen label, the labels of a multi-select answer, and the user's own text", () => {
    const [a, b] = resolveQuestion(
      [single, multi],
      [
        { question: "Colour?", answer: "Blue" },
        { question: "Parts?", answer: "API, Web, mobile" },
      ],
      "answered",
    );
    expect(a).toMatchObject({ answered: true, chosen: ["Blue"], other: null });
    expect(b).toMatchObject({ answered: true, chosen: ["API", "Web, mobile"], other: null });
    const [own, mixed] = resolveQuestion(
      [single, multi],
      [
        { question: "Colour?", answer: "Green, I think" },
        { question: "Parts?", answer: "Docs, and a changelog" },
      ],
      "answered",
    );
    expect(own).toMatchObject({ chosen: [], other: "Green, I think" });
    expect(mixed).toMatchObject({ chosen: ["Docs"], other: "and a changelog" });
  });

  it("has no answer while waiting or declined, or for a question the result lacks", () => {
    for (const state of ["waiting", "declined"] as const) {
      expect(
        resolveQuestion([single], [{ question: "Colour?", answer: "Red" }], state)[0],
      ).toMatchObject({
        answered: false,
        chosen: [],
        other: null,
      });
    }
    expect(
      resolveQuestion([single, multi], [{ question: "Colour?", answer: "Red" }], "answered")[1]
        ?.answered,
    ).toBe(false);
  });
});
