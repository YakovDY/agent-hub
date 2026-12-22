import { describe, expect, it } from "vitest";
import { visibleText } from "../src/index.ts";

describe("visibleText", () => {
  it("shows direction marks and other unseen characters as escapes", () => {
    expect(visibleText("echo ok \u202e\u2066 x \u2069 #")).toBe(
      "echo ok \\u202e\\u2066 x \\u2069 #",
    );
    expect(visibleText("a\u200bb\u200fc\ufeff\u00ad\u0007\u001b[2K\u2028")).toBe(
      "a\\u200bb\\u200fc\\ufeff\\u00ad\\u0007\\u001b[2K\\u2028",
    );
    expect(visibleText("one\rtwo")).toBe("one\\u000dtwo");
    expect(visibleText("a\u{E0041}b")).toBe("a\\u{e0041}b");
    // Not format characters by category, but just as unseen.
    expect(visibleText("a\u3164b\u115fc\ufe0fd\u034f\u2800\u{E0101}")).toBe(
      "a\\u3164b\\u115fc\\ufe0fd\\u034f\\u2800\\u{e0101}",
    );
    // A joiner between letters is not part of an emoji.
    expect(visibleText("r\u200dm")).toBe("r\\u200dm");
  });

  it("leaves ordinary text, line breaks and emoji as they are", () => {
    for (const text of [
      "Зберегти зміни у файлі «ґанок.txt» — об’єкт №5\n\tдалі\r\nкінець",
      "👨‍👩‍👧‍👦 🏳️‍🌈 👩🏽‍💻 ❤️‍🔥 🇺🇦 👍🏿 1\uFE0F\u20E3 ☎\uFE0E",
      "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
    ]) {
      expect(visibleText(text)).toBe(text);
    }
  });
});
