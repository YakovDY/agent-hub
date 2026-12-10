/** The per-device theme choice (FB-43): storage helpers, the `<html>` classes, the early script. */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  applyTheme,
  DEFAULT_CHOICE,
  MODE_KEY,
  MODES,
  readThemeChoice,
  THEME_IDS,
  THEME_KEY,
  type ThemeChoice,
  themeClassName,
  writeThemeChoice,
} from "./theme.ts";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const throwing = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("readThemeChoice", () => {
  it("defaults to the clear theme and the system mode", () => {
    expect(DEFAULT_CHOICE).toEqual({ theme: "clear", mode: "system" });
    expect(readThemeChoice(memory())).toEqual(DEFAULT_CHOICE);
    expect(readThemeChoice(null)).toEqual(DEFAULT_CHOICE);
  });

  it("reads a stored theme and mode", () => {
    expect(readThemeChoice(memory({ [THEME_KEY]: "warm", [MODE_KEY]: "dark" }))).toEqual({
      theme: "warm",
      mode: "dark",
    });
  });

  it("falls back per half on unknown values", () => {
    expect(readThemeChoice(memory({ [THEME_KEY]: "neon", [MODE_KEY]: "light" }))).toEqual({
      theme: "clear",
      mode: "light",
    });
    expect(readThemeChoice(memory({ [THEME_KEY]: "contrast", [MODE_KEY]: "sepia" }))).toEqual({
      theme: "contrast",
      mode: "system",
    });
  });

  it("gives the default when the storage cannot be read", () => {
    expect(readThemeChoice(throwing)).toEqual(DEFAULT_CHOICE);
  });
});

describe("writeThemeChoice", () => {
  it("stores both halves under the device keys", () => {
    const storage = memory();
    writeThemeChoice({ theme: "contrast", mode: "light" }, storage);
    expect(storage.data.get("agent-hub.theme")).toBe("contrast");
    expect(storage.data.get("agent-hub.mode")).toBe("light");
    expect(readThemeChoice(storage)).toEqual({ theme: "contrast", mode: "light" });
  });

  it("never throws when the storage is blocked or missing", () => {
    expect(() => writeThemeChoice(DEFAULT_CHOICE, throwing)).not.toThrow();
    expect(() => writeThemeChoice(DEFAULT_CHOICE, null)).not.toThrow();
  });
});

describe("themeClassName and applyTheme", () => {
  it("names the theme, plus the mode only when it is forced", () => {
    expect(themeClassName({ theme: "clear", mode: "system" })).toBe("theme-clear");
    expect(themeClassName({ theme: "warm", mode: "dark" })).toBe("theme-warm mode-dark");
    expect(themeClassName({ theme: "contrast", mode: "light" })).toBe("theme-contrast mode-light");
  });

  function fakeDocument(background: string) {
    const meta = { content: "#0F172A", setAttribute: (_: string, v: string) => (meta.content = v) };
    const doc = {
      documentElement: { className: "theme-clear" },
      body: {},
      querySelector: (selector: string) => (selector.includes("theme-color") ? meta : null),
      defaultView: { getComputedStyle: () => ({ backgroundColor: background }) },
    };
    return { doc: doc as unknown as Document, meta, root: doc.documentElement };
  }

  it("sets the classes on <html> and points theme-color at the page colour", () => {
    const { doc, meta, root } = fakeDocument("rgb(11, 15, 22)");
    applyTheme({ theme: "warm", mode: "dark" }, doc);
    expect(root.className).toBe("theme-warm mode-dark");
    expect(meta.content).toBe("rgb(11, 15, 22)");
  });

  it("replaces a previous mode class", () => {
    const { doc, root } = fakeDocument("rgb(1, 1, 1)");
    applyTheme({ theme: "clear", mode: "dark" }, doc);
    applyTheme({ theme: "clear", mode: "system" }, doc);
    expect(root.className).toBe("theme-clear");
  });

  it("keeps other classes on <html>", () => {
    const { doc, root } = fakeDocument("rgb(1, 1, 1)");
    root.className = "theme-clear resizing";
    applyTheme({ theme: "contrast", mode: "light" }, doc);
    expect(root.className).toBe("theme-contrast mode-light resizing");
  });

  it("leaves theme-color alone when no colour resolved", () => {
    const { doc, meta } = fakeDocument("");
    applyTheme(DEFAULT_CHOICE, doc);
    expect(meta.content).toBe("#0F172A");
  });
});

describe("public/theme-init.js (the no-flash script)", () => {
  const script = readFileSync(new URL("../../public/theme-init.js", import.meta.url), "utf8");

  function run(storage: unknown): string {
    const documentElement = { className: "" };
    runInNewContext(script, { document: { documentElement }, localStorage: storage });
    return documentElement.className;
  }

  it("sets the same classes as applyTheme for every stored choice", () => {
    for (const theme of THEME_IDS) {
      for (const mode of MODES) {
        const choice: ThemeChoice = { theme, mode };
        expect(run(memory({ [THEME_KEY]: theme, [MODE_KEY]: mode }))).toBe(themeClassName(choice));
      }
    }
  });

  it("applies the defaults for nothing stored, junk, or blocked storage", () => {
    expect(run(memory())).toBe(themeClassName(DEFAULT_CHOICE));
    expect(run(memory({ [THEME_KEY]: "x", [MODE_KEY]: "y" }))).toBe(themeClassName(DEFAULT_CHOICE));
    expect(run(throwing)).toBe(themeClassName(DEFAULT_CHOICE));
  });

  it("is loaded by both entry pages before the title", () => {
    for (const page of ["../../index.html", "../../m/index.html"]) {
      const html = readFileSync(new URL(page, import.meta.url), "utf8");
      expect(html).toContain('<script src="/theme-init.js"></script>');
      expect(html).toContain('class="theme-clear"');
    }
  });
});
