/**
 * Golden pixel hashes for the meadow art (AD-85). Runs the art page's own drawing code
 * (`slime-animations-1.html`, cut at `// ---- Page wiring`) in `node:vm` against the shared
 * pixel buffer, draws the same frames with the ported art, and hashes both. The committed
 * `golden.json` must equal both; `--check` exits 1 on drift, no flag rewrites it.
 *
 * Usage: node packages/web/scripts/meadow-golden.ts [--check]
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { bakeFrame } from "../src/meadow/art/bake.ts";
import { createDocumentShim } from "../src/meadow/art/canvas-shim.ts";
import { ANIM_ORDER, type MainAnim, STAND_IN } from "../src/meadow/art/frames.ts";
import { grass } from "../src/meadow/art/grass.ts";
import { PixelBuffer } from "../src/meadow/art/pixels.ts";
import { clearSpriteCache } from "../src/meadow/art/sprite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../../..");
export const ART_PAGE = join(
  ROOT,
  "_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html",
);
export const GOLDEN_PATH = join(here, "../src/meadow/art/golden.json");
export const TRANSLUCENCY = 10;

/** Which page group and variant each stand-in animation is (variant 1 per state, OQ-E05-2). */
const PAGE_GROUP: Record<MainAnim, { id: string; variant: number }> = {
  idle: { id: "idle", variant: 0 },
};

export interface Goldens {
  /** `<anim>|<colour>|<frame>` → sha256(rgba).slice(0, 16). */
  frames: Record<string, string>;
  grass: string;
}

const hash = (data: Uint8ClampedArray): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 16);

interface PageArt {
  COLORS: string[];
  GROUPS: Array<{
    id: string;
    variants: Array<{ n: number; fps: number; draw: (A: object, i: number) => void }>;
  }>;
  A: Record<string, unknown>;
  grass(w: number, h: number): PixelBuffer;
  setClear(value: number): void;
}

/** Loads the page's drawing code (everything before the page wiring) into a vm. */
function loadPage(): PageArt {
  const html = readFileSync(ART_PAGE, "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error("no <script> in the art page");
  const cut = script.indexOf("// ---- Page wiring");
  if (cut < 0) throw new Error("art page has no '// ---- Page wiring' marker");
  const code = `${script.slice(0, cut)}\nglobalThis.__art = {COLORS, GROUPS, A, grass: (w, h) => { seed = 7; return grass(w, h); }, setClear: (v) => { clear = v; cache.clear(); }};\n}`;
  const context = createContext({ document: createDocumentShim() });
  runInContext(code, context);
  return (context as unknown as { __art: PageArt }).__art;
}

/** Hashes of the page's own frames and of the port's, per stand-in × colour × frame. */
export function deriveGoldens(): { colors: string[]; page: Goldens; port: Goldens } {
  const art = loadPage();
  art.setClear(TRANSLUCENCY / 100);
  clearSpriteCache();
  const page: Goldens = { frames: {}, grass: "" };
  const port: Goldens = { frames: {}, grass: "" };
  for (const id of ANIM_ORDER) {
    const where = PAGE_GROUP[id];
    const variant = art.GROUPS.find((g) => g.id === where.id)?.variants[where.variant];
    if (variant === undefined) throw new Error(`page has no ${where.id} variant ${where.variant}`);
    if (variant.n !== STAND_IN[id].count || variant.fps !== STAND_IN[id].fps) {
      throw new Error(`${id}: the port's frame count or fps differs from the page`);
    }
    for (const color of art.COLORS) {
      for (let i = 0; i < variant.n; i++) {
        const canvas = new PixelBuffer(44, 44);
        Object.assign(art.A, { g: canvas, R: 9, sr: 5, v: 0, tall: 1.5, cx: 22, gy: 35, color });
        variant.draw(art.A, i);
        page.frames[`${id}|${color}|${i}`] = hash(canvas.data);
        port.frames[`${id}|${color}|${i}`] = hash(
          bakeFrame(id, i, { shape: 0, color, translucency: TRANSLUCENCY }).data,
        );
      }
    }
  }
  // The page's `grass(w, h)` draws with its global seed, 7 at load.
  page.grass = hash(art.grass(96, 64).data);
  port.grass = hash(grass(96, 64, 7).data);
  return { colors: art.COLORS, page, port };
}

function main(): void {
  const { page, port } = deriveGoldens();
  const next = JSON.stringify({ translucency: TRANSLUCENCY, ...port }, null, 1);
  if (JSON.stringify(page) !== JSON.stringify(port)) {
    console.error("meadow:golden: the port's frames differ from the art page's own drawing");
    process.exit(1);
  }
  if (process.argv.includes("--check")) {
    let committed = "";
    try {
      committed = readFileSync(GOLDEN_PATH, "utf8");
    } catch {
      // Missing file counts as drift.
    }
    // Compare parsed values: biome may reformat the committed file.
    const same = (() => {
      try {
        return JSON.stringify(JSON.parse(committed)) === JSON.stringify(JSON.parse(next));
      } catch {
        return false;
      }
    })();
    if (!same) {
      console.error("meadow:golden: drift against golden.json (run npm run meadow:golden)");
      process.exit(1);
    }
    console.log("meadow:golden: no drift");
    return;
  }
  writeFileSync(GOLDEN_PATH, `${next}\n`);
  console.log(`meadow:golden: wrote ${Object.keys(port.frames).length} frame hashes`);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
