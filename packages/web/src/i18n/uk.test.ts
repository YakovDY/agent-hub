import { describe, expect, it } from "vitest";
import {
  formatAgo,
  formatDate,
  formatDateTime,
  formatDuration,
  formatElapsed,
  formatMegabytes,
  formatNumber,
  formatTime,
  formatTimeSeconds,
} from "./format.ts";
import { messages, openLabel, plural, t, waitingForLabel } from "./uk.ts";

const FORMS = { one: "сесія", few: "сесії", many: "сесій" };

describe("plural", () => {
  it.each([
    [0, "сесій"],
    [1, "сесія"],
    [2, "сесії"],
    [5, "сесій"],
    [11, "сесій"],
    [21, "сесія"],
    [22, "сесії"],
    [25, "сесій"],
    [111, "сесій"],
  ])("%i takes the form %s", (n, form) => {
    expect(plural(n, FORMS)).toBe(form);
  });

  it("uses `other` for a fraction, `many` by default", () => {
    expect(plural(1.5, FORMS)).toBe("сесій");
    expect(plural(1.5, { ...FORMS, other: "сесії" })).toBe("сесії");
  });
});

describe("t", () => {
  it("returns a plain message and fills a function message with its params", () => {
    expect(t("attention.empty")).toBe("Жоден агент на вас не чекає.");
    expect(t("attention.resolved.answeredInHub", { device: "Mac" })).toBe(
      "Відповідь дано в хабі на пристрої «Mac»",
    );
  });

  it("declines a counted noun", () => {
    expect(t("roster.sessionCount", { n: 1 })).toBe("1 сесія");
    expect(t("roster.sessionCount", { n: 3 })).toBe("3 сесії");
    expect(t("roster.sessionCount", { n: 5 })).toBe("5 сесій");
    expect(t("roster.sessionCount", { n: 21 })).toBe("21 сесія");
    expect(t("roster.sessionCount", { n: 0 })).toBe("0 сесій");
  });

  it("puts the core's code after the Ukrainian sentence", () => {
    expect(
      t("errors.withCode", {
        text: t("errors.attention.already_resolved"),
        code: "already_resolved",
      }),
    ).toBe("На цей запит уже відповіли або його закрили (already_resolved).");
  });

  it("is a compile-time error to misspell a key or break a param list", () => {
    // @ts-expect-error unknown key
    expect(() => t("no.such.key")).toThrow();
    // @ts-expect-error missing params
    expect(() => t("roster.sessionCount")).toThrow();
    // @ts-expect-error extra params for a plain message
    expect(t("attention.empty", { n: 1 })).toBe("Жоден агент на вас не чекає.");
  });

  it("uses the typographic apostrophe, never the ASCII one, in Ukrainian words", () => {
    for (const [key, message] of Object.entries(messages)) {
      const sample = typeof message === "string" ? message : message({ n: 1 } as never);
      expect(sample, key).not.toMatch(/[А-Яа-яЄєІіЇїҐґ]'[А-Яа-яЄєІіЇїҐґ]/);
    }
  });
});

describe("openLabel", () => {
  it("labels a known value, and one of a newer core in general words", () => {
    expect(openLabel("state", "working")).toBe("працює");
    expect(openLabel("state", "foo")).toBe("інший стан");
    expect(openLabel("state", "constructor")).toBe("інший стан");
    expect(openLabel("notify.kind", "foo")).toBe("foo");
  });
});

describe("format", () => {
  const AT = "2026-12-06T14:05:09Z";

  it("formats date and time with uk-UA", () => {
    expect(formatDateTime(AT)).toMatch(/^6 груд\. 2026 р\., \d{2}:\d{2}$/);
    expect(formatDate(AT)).toBe("6 груд. 2026 р.");
    expect(formatTime(AT)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatTimeSeconds(AT)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("formats numbers with a decimal comma and a space between thousands", () => {
    expect(formatNumber(1234.56)).toMatch(/^1\s234,56$/u);
    expect(formatMegabytes(1_500_000)).toBe("1,5 МБ");
  });

  it("formats elapsed time and durations in Ukrainian units", () => {
    expect(formatElapsed(12)).toBe("12 с");
    expect(formatElapsed(300)).toBe("5 хв");
    expect(formatElapsed(3 * 3600)).toBe("3 год");
    expect(formatElapsed(2 * 86_400)).toBe("2 д");
    expect(formatAgo(Date.parse(AT) - 180_000, Date.parse(AT))).toBe("3 хв тому");
    expect(formatDuration(125_000)).toBe("2 хв 5 с");
    expect(formatDuration(45_000)).toBe("45 с");
    expect(formatDuration(3_780_000)).toBe("1 год 3 хв");
  });
});

describe("waitingForLabel", () => {
  it("has words for what a plugin may naturally send", () => {
    expect(waitingForLabel("permission_prompt")).toBe("дозвіл");
    expect(waitingForLabel("permission")).toBe("дозвіл");
    expect(waitingForLabel("question")).toBe("питання");
  });

  it("never shows a code it has no words for", () => {
    for (const code of ["sandbox_request", "constructor", "other"]) {
      expect(waitingForLabel(code)).toBe("інша причина");
    }
  });
});
