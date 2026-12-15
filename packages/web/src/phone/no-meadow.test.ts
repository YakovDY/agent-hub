import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Static (non-dynamic) relative imports of a source file, resolved to absolute paths. */
function staticImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of text.matchAll(
    /(?:^|\n)\s*(?:import|export)\s[^;'"]*?from\s+["'](\.[^"']+)["']|(?:^|\n)\s*import\s+["'](\.[^"']+)["']/g,
  )) {
    const spec = (m[1] ?? m[2]) as string;
    if (/\.(css|svg)$/.test(spec)) continue;
    out.push(resolve(dirname(file), spec));
  }
  return out;
}

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const next of staticImports(file)) {
      if (/\.tsx?$/.test(next)) stack.push(next);
    }
  }
  return seen;
}

describe("the meadow stays out of the phone entry (AD-96)", () => {
  const meadowDir = `${join(SRC, "meadow")}/`;

  it("no module under src/meadow is reachable statically from PhoneApp or Root", () => {
    for (const entry of ["phone/PhoneApp.tsx", "Root.tsx"]) {
      const modules = [...reachable(join(SRC, entry))];
      expect(
        modules.filter((m) => m.startsWith(meadowDir)),
        entry,
      ).toEqual([]);
    }
  });

  it("FB-81: the pages the phone shell lazy-loads reach no meadow module", () => {
    for (const entry of [
      "pages/LaunchPage.tsx",
      "pages/HistoryPage.tsx",
      "pages/MetricsPage.tsx",
      "phone/PhoneConversation.tsx",
    ]) {
      const modules = [...reachable(join(SRC, entry))];
      expect(
        modules.filter((m) => m.startsWith(meadowDir)),
        entry,
      ).toEqual([]);
    }
  });

  it("App reaches the meadow only through a dynamic import()", () => {
    const text = readFileSync(join(SRC, "App.tsx"), "utf8");
    expect(text).toMatch(/import\(\s*"\.\/meadow\/Meadow\.tsx"\s*\)/);
    expect(staticImports(join(SRC, "App.tsx")).filter((m) => m.startsWith(meadowDir))).toEqual([]);
  });

  it("Settings reaches the meadow's art only through a dynamic import() (shape previews)", () => {
    const text = readFileSync(join(SRC, "pages/ProjectsSettings.tsx"), "utf8");
    expect(text).toMatch(/import\(\s*"\.\.\/meadow\/ShapePreview\.tsx"\s*\)/);
    for (const file of ["pages/ProjectsSettings.tsx", "pages/SettingsPage.tsx"]) {
      expect(
        [...reachable(join(SRC, file))].filter((m) => m.startsWith(meadowDir)),
        file,
      ).toEqual([]);
    }
  });

  it("ShapePreview reaches only the art, never the renderer or PixiJS", () => {
    const modules = [...reachable(join(SRC, "meadow/ShapePreview.tsx"))];
    for (const m of modules) {
      if (!m.startsWith(meadowDir)) continue;
      expect(m.startsWith(`${join(SRC, "meadow/art")}/`) || m.endsWith("ShapePreview.tsx"), m).toBe(
        true,
      );
    }
    expect(readFileSync(join(SRC, "meadow/ShapePreview.tsx"), "utf8")).not.toMatch(/pixi\.js/);
  });

  it("src/meadow-settings imports nothing from the meadow", () => {
    for (const file of ["schema.ts", "store.ts"]) {
      const specs = staticImports(join(SRC, "meadow-settings", file));
      expect(
        specs.filter((m) => m.startsWith(meadowDir)),
        file,
      ).toEqual([]);
    }
  });

  it("the phone settings show the projects card without the slime shapes (FB-81)", () => {
    const text = readFileSync(join(SRC, "phone/PhoneSettings.tsx"), "utf8");
    expect(text).toMatch(/<ProjectsSettings shapes=\{false\} \/>/);
    expect(text).not.toMatch(/MeadowSettings/);
  });

  it("PhoneApp does not mention the meadow", () => {
    expect(readFileSync(join(SRC, "phone/PhoneApp.tsx"), "utf8")).not.toMatch(/meadow/i);
  });
});
