import { describe, expect, it } from "vitest";
import { answeredInput, checkAnswers, parseQuestions } from "./questions.ts";

const input = {
  questions: [
    {
      question: "Which colour?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Red", description: "warm" },
        { label: "Blue", description: "cool" },
      ],
    },
    { question: "Which sizes?", multiSelect: true, options: [{ label: "S" }, { label: "M" }] },
  ],
};

describe("parseQuestions", () => {
  it("mirrors the input with defaults", () => {
    const qs = parseQuestions(input);
    expect(qs).toHaveLength(2);
    expect(qs[0]?.options[1]).toEqual({ label: "Blue", description: "cool" });
    expect(qs[1]).toEqual({
      question: "Which sizes?",
      header: null,
      multiSelect: true,
      options: [
        { label: "S", description: null },
        { label: "M", description: null },
      ],
    });
  });
  it("skips malformed input", () => {
    expect(parseQuestions({})).toEqual([]);
    expect(parseQuestions({ questions: [null, 3, { question: 4 }, { options: [] }] })).toEqual([]);
  });
});

describe("checkAnswers", () => {
  const qs = parseQuestions(input);
  it("accepts single, multi (joined) and free text", () => {
    expect(checkAnswers(qs, { "Which colour?": "Blue", "Which sizes?": "S, M" })).toBe("ok");
    expect(checkAnswers(qs, { "Which colour?": "my own", "Which sizes?": "S" })).toBe("ok");
  });
  it("rejects missing key, unknown key, none, empty values and no questions", () => {
    expect(checkAnswers(qs, { "Which colour?": "Blue" })).toBe("invalid");
    expect(checkAnswers(qs, { "Which colour?": "Blue", "Which sizes?": "S", x: "y" })).toBe(
      "invalid",
    );
    expect(checkAnswers(qs, { "Which colour?": "Blue", other: "S" })).toBe("invalid");
    expect(checkAnswers(qs, undefined)).toBe("invalid");
    expect(checkAnswers(qs, { "Which colour?": " ", "Which sizes?": "S" })).toBe("invalid");
    expect(checkAnswers([], {})).toBe("invalid");
  });
});

describe("answeredInput", () => {
  it("adds only answers", () => {
    expect(answeredInput({ a: 1 }, { q: "x" })).toEqual({ a: 1, answers: { q: "x" } });
  });
});
