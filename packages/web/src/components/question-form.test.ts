import type { AttentionQuestion } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { buildAnswers } from "./question-form.ts";

const single: AttentionQuestion = {
  question: "Colour?",
  header: "C",
  multiSelect: false,
  options: [
    { label: "Red", description: null },
    { label: "Blue", description: null },
  ],
};
const multi: AttentionQuestion = {
  question: "Sizes?",
  header: null,
  multiSelect: true,
  options: [
    { label: "S", description: null },
    { label: "M", description: null },
    { label: "L", description: null },
  ],
};

describe("buildAnswers", () => {
  it("single select is the label, multi the labels joined in option order", () => {
    expect(
      buildAnswers([single, multi], {
        "Colour?": { labels: ["Blue"], other: "" },
        "Sizes?": { labels: ["L", "S"], other: "" },
      }),
    ).toEqual({ "Colour?": "Blue", "Sizes?": "S, L" });
  });
  it("Other text wins and is trimmed", () => {
    expect(buildAnswers([single], { "Colour?": { labels: ["Red"], other: "  teal  " } })).toEqual({
      "Colour?": "teal",
    });
  });
  it("is null until every question has an answer", () => {
    expect(buildAnswers([single, multi], { "Colour?": { labels: ["Red"], other: "" } })).toBeNull();
    expect(buildAnswers([single], { "Colour?": { labels: [], other: " " } })).toBeNull();
    expect(buildAnswers([single], {})).toBeNull();
    expect(buildAnswers([], {})).toBeNull();
  });
});
