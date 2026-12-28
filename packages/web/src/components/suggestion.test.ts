/** FB-115: when the proposed next message is offered and what a key does with it. */
import { describe, expect, it } from "vitest";
import { composerSuggestion, offeredSuggestion, suggestionKey } from "./suggestion.ts";

describe("offeredSuggestion", () => {
  it("is offered in an exactly empty, writable field", () => {
    expect(offeredSuggestion("run the tests", "", false)).toBe("run the tests");
  });

  it("is not offered over any text, even a space or a newline", () => {
    for (const value of ["a", " ", "\n", "/"]) {
      expect(offeredSuggestion("run the tests", value, false)).toBeNull();
    }
  });

  it("is not offered in a read-only field or when there is none", () => {
    expect(offeredSuggestion("run the tests", "", true)).toBeNull();
    for (const none of [null, undefined, ""]) {
      expect(offeredSuggestion(none, "", false)).toBeNull();
    }
  });
});

describe("suggestionKey", () => {
  it("takes on Tab and ArrowRight, dismisses on Escape", () => {
    expect(suggestionKey({ key: "Tab" })).toBe("take");
    expect(suggestionKey({ key: "ArrowRight" })).toBe("take");
    expect(suggestionKey({ key: "Escape" })).toBe("dismiss");
  });

  it("leaves a key with a modifier alone: Shift+Tab always moves the focus", () => {
    for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"] as const) {
      for (const key of ["Tab", "ArrowRight", "Escape"]) {
        expect(suggestionKey({ key, [modifier]: true })).toBeNull();
      }
    }
  });

  it("leaves a composing input method its keys", () => {
    for (const key of ["Tab", "ArrowRight", "Escape"]) {
      expect(suggestionKey({ key, isComposing: true })).toBeNull();
    }
  });

  it("does nothing new on Enter or any other key", () => {
    for (const key of ["Enter", "ArrowLeft", "ArrowDown", "a", " "]) {
      expect(suggestionKey({ key })).toBeNull();
    }
  });
});

describe("composerSuggestion", () => {
  const suggestion = { text: "run the tests", at: "2026-12-28T10:00:00.000Z" };
  const state = {
    capable: true,
    mode: "message" as const,
    held: false,
    busy: false,
    hiddenAt: null,
  };

  it("is the session's text for a running session of a capable provider", () => {
    expect(composerSuggestion(suggestion, state)).toBe("run the tests");
  });

  it("is nothing without the capability, for a resting session, or while busy or held", () => {
    for (const off of [
      { capable: false },
      { mode: "continue" as const },
      { mode: "none" as const },
      { held: true },
      { busy: true },
    ]) {
      expect(composerSuggestion(suggestion, { ...state, ...off })).toBeNull();
    }
    expect(composerSuggestion(null, state)).toBeNull();
    expect(composerSuggestion(undefined, state)).toBeNull();
  });

  it("stays dismissed until a newer one comes", () => {
    const hidden = { ...state, hiddenAt: suggestion.at };
    expect(composerSuggestion(suggestion, hidden)).toBeNull();
    const newer = { text: "commit it", at: "2026-12-28T10:05:00.000Z" };
    expect(composerSuggestion(newer, hidden)).toBe("commit it");
  });
});
