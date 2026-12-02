import { describe, expect, it } from "vitest";
import { cutUtf8, inputText } from "./input-text.ts";

describe("inputText", () => {
  it("shows a Bash command as it is, markup included", () => {
    expect(inputText("Bash", { command: "echo '<script>alert(1)</script>'", timeout: 5 })).toEqual({
      text: "echo '<script>alert(1)</script>'",
      cut: false,
    });
  });

  it("shows Write, Edit and MultiEdit as the path and the text", () => {
    expect(inputText("Write", { file_path: "/p/a.txt", content: "hello" }).text).toBe(
      "/p/a.txt\n\nhello",
    );
    expect(
      inputText("Edit", { file_path: "/p/a.txt", old_string: "a", new_string: "b" }).text,
    ).toBe("/p/a.txt\n\n--- old\na\n+++ new\nb");
    expect(
      inputText("MultiEdit", {
        file_path: "/p/a.txt",
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
        ],
      }).text,
    ).toBe("/p/a.txt\n\n--- old\na\n+++ new\nb\n\n--- old\nc\n+++ new\nd");
  });

  it("shows any other tool, or an unexpected shape, as pretty JSON", () => {
    expect(inputText("WebFetch", { url: "https://x", prompt: "p" }).text).toBe(
      '{\n  "url": "https://x",\n  "prompt": "p"\n}',
    );
    expect(inputText("Bash", { cmd: "ls" }).text).toBe('{\n  "cmd": "ls"\n}');
  });

  it("cuts at 64 KiB on a character boundary", () => {
    const long = inputText("Bash", { command: "é".repeat(40_000) });
    expect(long.cut).toBe(true);
    expect(Buffer.byteLength(long.text, "utf8")).toBe(64 * 1024);
    expect(long.text).not.toContain("�");
    const emoji = cutUtf8("a😀😀", 4);
    expect(emoji).toEqual({ text: "a", cut: true });
    expect(cutUtf8("short", 10)).toEqual({ text: "short", cut: false });
  });
});
