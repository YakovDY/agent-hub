import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
  }
}

const IMPORT =
  /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const importsOf = (text: string): string[] =>
  [...text.matchAll(IMPORT)].map((m) => (m[1] ?? m[2] ?? m[3]) as string);

const meadow = [...files(here)].map((path) => ({
  rel: relative(here, path),
  text: readFileSync(path, "utf8"),
}));

describe("meadow imports (AD-82, AD-83, AD-95)", () => {
  it("only render/pixi imports pixi.js, with the unsafe-eval entry first", () => {
    for (const f of meadow) {
      const mentions = importsOf(f.text).some((i) => i === "pixi.js" || i.startsWith("pixi.js/"));
      expect(mentions, f.rel).toBe(f.rel.startsWith("render/pixi/"));
    }
    const entry = meadow.find((f) => f.rel === "render/pixi/index.ts");
    expect(importsOf(entry?.text ?? "")[0]).toBe("pixi.js/unsafe-eval");
  });

  it("model and art import no DOM-only API, React or PixiJS", () => {
    for (const f of meadow.filter((m) => /^(model|art)\//.test(m.rel))) {
      for (const i of importsOf(f.text)) {
        expect(i, f.rel).not.toMatch(/^(react|react-dom|pixi\.js)(\/|$)/);
      }
      const code = f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, f.rel).not.toMatch(
        /\b(document|window|HTMLCanvasElement|OffscreenCanvas)\b\s*[.[(]/,
      );
    }
  });

  it("adds no request, poll or socket and never loads PixiJS Assets", () => {
    for (const f of meadow) {
      const code = f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, f.rel).not.toMatch(
        /\bfetch\(|\bWebSocket\b|\bEventSource\b|\bXMLHttpRequest\b|\bsetInterval\b|\bAssets\b/,
      );
    }
  });

  it("imports no API module beyond the three gesture commands and the menu's three", () => {
    const allowed = new Set(["sendMessage", "continueSession", "askSubagentStatus"]);
    // FB-121: the context menu, and it alone, also offers what the row and the chat offer.
    const menuOnly = new Set(["removeSession", "interruptSession", "stopSession"]);
    for (const f of meadow) {
      for (const i of importsOf(f.text)) {
        if (!/(^|\/)api\//.test(i)) continue;
        expect(i, f.rel).toMatch(/api\/(sessions|subagents)\.ts$/);
      }
      const named = /import\s*\{([^}]*)\}\s*from\s*["'][^"']*api\/(?:sessions|subagents)\.ts["']/g;
      for (const m of f.text.matchAll(named)) {
        for (const name of (m[1] as string).split(",")) {
          const command = name.trim().replace(/^type\s+/, "");
          if (command === "") continue;
          const own = f.rel === "MeadowMenu.tsx" && menuOnly.has(command);
          expect(allowed.has(command) || own, `${f.rel}: ${name}`).toBe(true);
        }
      }
    }
    const used = meadow
      .flatMap((f) => [...f.text.matchAll(/\b(sendMessage|continueSession|askSubagentStatus)\(/g)])
      .map((m) => m[1]);
    expect(new Set(used)).toEqual(allowed);
  });
});
