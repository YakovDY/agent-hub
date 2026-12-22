import { describe, expect, it } from "vitest";
import { cutUtf8, inputText } from "./input-text.ts";

describe("inputText", () => {
  it("shows a Bash command as it is, markup included", () => {
    expect(inputText("Bash", { command: "echo '<script>alert(1)</script>'" })).toEqual({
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

  it("lists every key the short form does not show", () => {
    expect(inputText("Bash", { command: "ls", description: "List", timeout: 5 }).text).toBe(
      'ls\n\ndescription: "List"\n\n--- other input\ntimeout: 5',
    );
    for (const [tool, input] of [
      ["Bash", { command: "ls" }],
      ["Write", { file_path: "/p/a", content: "x" }],
      ["Edit", { file_path: "/p/a", old_string: "a", new_string: "b" }],
      ["MultiEdit", { file_path: "/p/a", edits: [{ old_string: "a", new_string: "b" }] }],
    ] as const) {
      expect(inputText(tool, { ...input, extra_key: "v" }).text).toContain('extra_key: "v"');
    }
    expect(
      inputText("MultiEdit", {
        file_path: "/p/a",
        edits: [{ old_string: "a", new_string: "b", note: "n" }],
      }).text,
    ).toContain('note: "n"');
    // A shown key that is not text is not shown by the body.
    expect(inputText("Write", { file_path: "/p/a", content: ["x"] }).text).toContain(
      'content: ["x"]',
    );
  });

  it("keeps a Bash description to one quoted line without the other-input block", () => {
    expect(inputText("Bash", { command: "ls", description: "List\nfiles" }).text).toBe(
      'ls\n\ndescription: "List\\nfiles"',
    );
    expect(inputText("Bash", { command: "ls", description: ["x"] }).text).toBe(
      'ls\n\n--- other input\ndescription: ["x"]',
    );
  });

  it("says nothing of a known flag that is off, and quotes a key that is not a plain name", () => {
    const edit = { file_path: "/p/a", old_string: "a", new_string: "b" };
    expect(inputText("Edit", { ...edit, replace_all: false }).text).toBe(
      inputText("Edit", edit).text,
    );
    expect(inputText("Bash", { command: "ls", "a\nb": 1 }).text).toContain('"a\\nb": 1');
  });

  it("puts flags that change how a call runs first", () => {
    expect(
      inputText("Bash", {
        command: "npm test",
        run_in_background: true,
        dangerouslyDisableSandbox: true,
      }).text,
    ).toBe("[run_in_background: true]\n[dangerouslyDisableSandbox: true]\n\nnpm test");
    expect(
      inputText("Edit", {
        file_path: "/p/a",
        old_string: "a",
        new_string: "b",
        replace_all: true,
      }).text,
    ).toMatch(/^\[replace_all: true\]\n\n\/p\/a/);
    expect(
      inputText("MultiEdit", {
        file_path: "/p/a",
        edits: [
          { old_string: "a", new_string: "b", replace_all: false },
          { old_string: "c", new_string: "d", replace_all: true },
        ],
      }).text,
    ).toMatch(/^\[replace_all: true \(edit 2\)\]\n\n/);
  });

  it("names every other key at the top of a text that is cut", () => {
    const long = inputText("Bash", {
      command: "x".repeat(70_000),
      description: "d",
      timeout: 5,
      dangerouslyDisableSandbox: true,
    });
    expect(long.cut).toBe(true);
    expect(long.text).toMatch(
      /^\[dangerouslyDisableSandbox: true\]\n\[other input keys: description, timeout\]\n\n/,
    );
    const other = inputText("Tool", { a: "x".repeat(70_000), run_in_background: true });
    expect(other.text).toMatch(/^\[run_in_background: true\]\n\[other input keys: a\]/);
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
