/**
 * Golden pixel hashes for the meadow art (AD-85). Runs the art pages' own drawing code
 * (`slime-animations-1.html`, and page 2 for the silent subagent, each cut at
 * `// ---- Page wiring`) in `node:vm` against the shared pixel buffer, draws the same frames
 * with the ported art, and hashes both. The committed `golden.json` must equal both; `--check`
 * exits 1 on drift, no flag rewrites it.
 *
 * Usage: node packages/web/scripts/meadow-golden.ts [--check]
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { type AnimId, type AtlasKind, bakeFrame, SUB_R } from "../src/meadow/art/bake.ts";
import { createDocumentShim } from "../src/meadow/art/canvas-shim.ts";
import { ANIM_ORDER, STAND_IN } from "../src/meadow/art/frames.ts";
import {
  type ForceKeys,
  GESTURE_ORDER,
  GESTURE_STAND_IN,
} from "../src/meadow/art/gesture-frames.ts";
import { grass } from "../src/meadow/art/grass.ts";
import { CELL } from "../src/meadow/art/kit.ts";
import { PixelBuffer } from "../src/meadow/art/pixels.ts";
import { SHAPES } from "../src/meadow/art/shapes.ts";
import { clearSpriteCache, sprite } from "../src/meadow/art/sprite.ts";
import { SUB_ORDER, SUB_STAND_IN } from "../src/meadow/art/sub-frames.ts";
import { sampleTc, WALK_ORDER, WALK_STAND_IN } from "../src/meadow/art/walk-frames.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../../..");
const ART_DIR = "_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes";
export const ART_PAGE = join(ROOT, ART_DIR, "slime-animations-1.html");
export const ART_PAGE_2 = join(ROOT, ART_DIR, "slime-animations-2.html");
/** Round 4: the half-size sleep Z (`SPR.z2`, `sleepFrame("z2")`) and the walk takes (`walkFrame`, `searchFrame`). */
export const ART_PAGE_4 = join(ROOT, ART_DIR, "slime-animations-4.html");
/** The accepted shapes page: its own rest sprite is hashed against the port's (story 4). */
export const SHAPES_PAGE = join(ROOT, ART_DIR, "slime-shapes-2.html");
export const GOLDEN_PATH = join(here, "../src/meadow/art/golden.json");
export const TRANSLUCENCY = 10;

export interface Goldens {
  /**
   * `<shape>|<main|main-sel|sub|sub-sel>|<anim>|<colour>|<frame>` → sha256(rgba).slice(0, 16),
   * for shape 0..3 (dome, drop, cube, eared); `rest|<shape>|<colour>` the resting sprite of the dome and the cube.
   */
  frames: Record<string, string>;
  grass: string;
}

const hash = (data: Uint8ClampedArray): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 16);

/**
 * Hash of a sprite's pixels cropped to its non-transparent box: the shapes page and the animation
 * pages size their sprite canvases differently, so only the drawn pixels are comparable.
 */
function hashOpaque(b: PixelBuffer): string {
  let x0 = b.width;
  let y0 = b.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      if ((b.data[(y * b.width + x) * 4 + 3] as number) === 0) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const out = new PixelBuffer(x1 - x0 + 1, y1 - y0 + 1);
  out.drawImage(b, -x0, -y0);
  return hash(out.data);
}

// The page's kit is untyped code run in a vm.
// biome-ignore lint/suspicious/noExplicitAny: page objects have no types
type Page = Record<string, any>;

interface PageArt {
  COLORS: string[];
  GROUPS: Array<{
    id: string;
    variants: Array<{ n: number; fps: number; draw: (A: object, i: number) => void }>;
  }>;
  A: Page;
  /** The page's ground shadow `shadow(g, x, y, r)`. */
  shadow(g: PixelBuffer, x: number, y: number, r: number): void;
  /** Round-4 page only: `sleepFrame(zs)(t)` gives `{x, draw}` of the sleep animation at `t` seconds. */
  sleepFrame?: (zs: string) => (t: number) => { draw: () => void };
  /** Round-4 page only: `walkFrame(kind)(t)` and `searchFrame(t)` at `t` seconds, and its walk timings. */
  walkFrame?: (kind: string) => (t: number) => { draw: () => void };
  searchFrame?: (t: number) => { draw: () => void };
  walkTimes?: { PAUSE: number; LEG: number };
  grass(w: number, h: number): PixelBuffer;
  setClear(value: number): void;
}

/** Loads an art page's drawing code (everything before the page wiring) into a vm. */
function loadPage(file: string): PageArt {
  const html = readFileSync(file, "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error("no <script> in the art page");
  const cut = script.indexOf("// ---- Page wiring");
  if (cut < 0) throw new Error("art page has no '// ---- Page wiring' marker");
  const code = `${script.slice(0, cut)}\nglobalThis.__art = {COLORS, GROUPS, A, shadow, sleepFrame: typeof sleepFrame === "undefined" ? undefined : sleepFrame, walkFrame: typeof walkFrame === "undefined" ? undefined : walkFrame, searchFrame: typeof searchFrame === "undefined" ? undefined : searchFrame, walkTimes: typeof PAUSE === "undefined" ? undefined : {PAUSE, LEG}, grass: (w, h) => { seed = 7; return grass(w, h); }, setClear: (v) => { clear = v; cache.clear(); }};\n}`;
  const context = createContext({ document: createDocumentShim() });
  runInContext(code, context);
  return (context as unknown as { __art: PageArt }).__art;
}

interface Row {
  kind: AtlasKind;
  id: AnimId;
  count: number;
  fps: number;
  file: 1 | 2 | 4;
  group: string;
  variant: number;
  /** `A.R` and the shift of the kit's ground point the page variant is drawn with. */
  R: number;
  dx: number;
  dy: number;
  /** Subagent rows: drop the parent's slime and the ring from the page's own drawing. */
  isolate: boolean;
  /** `sub-work`: the page circles the subagent around the parent; the port stands it at the point. */
  pin: boolean;
  /** Gesture rows: the page frame that frame 0 is, and the keys forced on every slime call. */
  from: number;
  force?: ForceKeys;
}

function rows(): Row[] {
  const out: Row[] = [];
  for (const id of ANIM_ORDER) {
    const d = STAND_IN[id];
    out.push({
      kind: "main",
      id,
      count: d.count,
      fps: d.fps,
      file: d.page.file ?? 1,
      group: d.page.id,
      variant: d.page.variant,
      R: 9,
      dx: 0,
      dy: 0,
      isolate: false,
      pin: false,
      from: 0,
    });
  }
  for (const id of SUB_ORDER) {
    const d = SUB_STAND_IN[id];
    out.push({
      kind: "sub",
      id,
      count: d.count,
      fps: d.fps,
      file: d.page.file,
      group: d.page.id,
      variant: d.page.variant,
      R: d.R,
      dx: d.anchor.dx,
      dy: d.anchor.dy,
      isolate: d.page.isolate,
      pin: id === "sub-work",
      from: 0,
    });
  }
  for (const id of WALK_ORDER) {
    const d = WALK_STAND_IN[id];
    out.push({
      kind: "main",
      id,
      count: d.count,
      fps: d.fps,
      file: 4,
      group: d.page.id,
      variant: d.page.variant,
      R: 9,
      dx: 0,
      dy: 0,
      isolate: false,
      pin: false,
      from: 0,
    });
  }
  for (const kind of ["main", "sub"] as const) {
    for (const id of GESTURE_ORDER) {
      const d = GESTURE_STAND_IN[id];
      out.push({
        kind,
        id,
        count: d.count,
        fps: d.fps,
        file: 1,
        group: d.page.id,
        variant: d.page.variant,
        R: kind === "main" ? 9 : SUB_R,
        dx: 0,
        dy: 0,
        isolate: false,
        pin: false,
        from: d.page.from,
        force: d.force,
      });
    }
  }
  return out;
}

/**
 * The page's kit `A` as a variant sees it: slime calls without `R` (the parent) draw into a
 * throwaway buffer, `ring` is a no-op, `sub-work` stands the subagent at the point, `glow` is
 * forced on every drawn slime call (the selected look), or no slime draws at all (sparks only).
 */
function wrapKit(
  real: Page,
  o: { isolate: boolean; pin: boolean; glow: boolean; none?: boolean; force?: ForceKeys },
): object {
  return new Proxy(real, {
    get(target, prop) {
      if (prop === "slime") {
        return (call: Page = {}) => {
          if (o.none) return { x: 0, y: 0, top: 0, topx: 0 };
          const isSub = call.R !== undefined;
          if (o.isolate && !isSub) {
            const keep = real.g;
            real.g = new PixelBuffer(CELL.w, CELL.h);
            try {
              return real.slime(call);
            } finally {
              real.g = keep;
            }
          }
          const next: Page = { ...call };
          if (o.pin && isSub) {
            next.ax = real.cx;
            next.ay = real.gy;
          }
          if (o.force) Object.assign(next, o.force);
          if (o.glow) next.glow = [1, 3];
          return real.slime(next);
        };
      }
      if (prop === "__glow") return o.glow;
      if (prop === "ring" && o.isolate) return () => {};
      return target[prop as string];
    },
  });
}

/**
 * A round-4 variant, drawn by the page's own frame functions through its `A`: the glow of the
 * selected look is forced by wrapping `A.slime` for the call. Sleep is `sleepFrame("z2")`; the
 * walk rows are `walkFrame(kind)` (right leg, then left leg) and `searchFrame` (the first walk
 * goes right, the last goes left) at the time the port's frame samples.
 */
function roundFour(art: PageArt, id: AnimId): PageArt["GROUPS"][number]["variants"][number] {
  const frame = ((): { n: number; fps: number; at: (i: number) => { draw: () => void } } => {
    if (id === "sleep" && art.sleepFrame !== undefined) {
      const sleep = art.sleepFrame("z2");
      return { n: 8, fps: 4, at: (i) => sleep((i + 0.01) / 4) };
    }
    const walk = WALK_STAND_IN[id as keyof typeof WALK_STAND_IN];
    const times = art.walkTimes;
    if (walk === undefined || times === undefined) throw new Error(`round 4 has no ${id}`);
    const { PAUSE, LEG } = times;
    const kind = walk.kind;
    if (walk.mag) {
      const search = art.searchFrame;
      if (search === undefined) throw new Error("round 4 has no searchFrame");
      return {
        n: walk.count,
        fps: walk.fps,
        at: (i) => search((walk.right ? 8 / 6 : 8) + sampleTc(kind, i)),
      };
    }
    const page = art.walkFrame?.(kind);
    if (page === undefined) throw new Error("round 4 has no walkFrame");
    return {
      n: walk.count,
      fps: walk.fps,
      at: (i) => page((walk.right ? PAUSE : 2 * PAUSE + LEG) + sampleTc(kind, i)),
    };
  })();
  return {
    n: frame.n,
    fps: frame.fps,
    draw: (kit, i) => {
      const glow = (kit as Page).__glow === true;
      const orig = art.A.slime;
      art.A.slime = (call: Page = {}) => orig.call(art.A, glow ? { ...call, glow: [1, 3] } : call);
      try {
        frame.at(i).draw();
      } finally {
        art.A.slime = orig;
      }
    },
  };
}

/** The shapes page's `sprite(v, R, f, colour, blink)` and its colours, run in a vm (no page wiring). */
function loadShapesPage(): {
  COLORS: string[];
  sprite(v: number, R: number, f: number, color: string, blink: boolean): PixelBuffer;
} {
  const html = readFileSync(SHAPES_PAGE, "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error("no <script> in the shapes page");
  const cut = script.indexOf("let seed=7");
  if (cut < 0) throw new Error("shapes page: no 'let seed=7' marker after sprite()");
  const code = `${script.slice(0, cut)}\nglobalThis.__shapes = {COLORS, sprite};\n}`;
  const context = createContext({ document: createDocumentShim() });
  runInContext(code, context);
  return (context as unknown as { __shapes: ReturnType<typeof loadShapesPage> }).__shapes;
}

/**
 * Shapes whose resting sprite is comparable with the shapes page's own. The page draws the
 * drop's lean and the eared shape's ear wobble from its frame phase (`lag`, never 0 at a whole
 * frame); the animation pages (the art source, AD-85) draw them as a pose instead, so those two
 * differ by design (decisions 2026-12-09 "E05 story 4"). Dome and cube equal the page.
 */
export const REST_SHAPES: readonly number[] = [0, 2];

/** The four shapes' indices (the art's `SHAPES` order). */
const SHAPE_IDS = SHAPES.map((_, i) => i);

/** Hashes of the page's own frames and of the port's, per shape × atlas kind × animation × colour × frame. */
export function deriveGoldens(): { colors: string[]; page: Goldens; port: Goldens } {
  const pages = { 1: loadPage(ART_PAGE), 2: loadPage(ART_PAGE_2), 4: loadPage(ART_PAGE_4) };
  for (const art of Object.values(pages)) art.setClear(TRANSLUCENCY / 100);
  clearSpriteCache();
  const sparks = pages[1].GROUPS.find((g) => g.id === "sel")?.variants[1];
  if (sparks === undefined) throw new Error("page has no sel variant 2");
  const page: Goldens = { frames: {}, grass: "" };
  const port: Goldens = { frames: {}, grass: "" };
  for (const row of rows()) {
    const art = pages[row.file];
    const variant =
      row.id === "shadow"
        ? {
            n: 1,
            fps: 1,
            draw: (kit: object) => {
              const k = kit as Page;
              art.shadow(k.g, k.cx, k.gy, k.R);
            },
          }
        : row.file === 4
          ? roundFour(art, row.id)
          : art.GROUPS.find((g) => g.id === row.group)?.variants[row.variant];
    if (variant === undefined) throw new Error(`page has no ${row.group} variant ${row.variant}`);
    if (row.from + row.count > variant.n || variant.fps !== row.fps) {
      throw new Error(`${row.id}: the port's frame count or fps differs from the page`);
    }
    for (const sel of [false, true]) {
      // The shadow draw always uses the plain atlas: the selected atlases have no shadow row.
      if (sel && row.id === "shadow") continue;
      const kind = sel ? `${row.kind}-sel` : row.kind;
      for (const shape of SHAPE_IDS) {
        const tall = (SHAPES[shape] as (typeof SHAPES)[number]).tall;
        for (const color of art.COLORS) {
          for (let i = 0; i < row.count; i++) {
            const canvas = new PixelBuffer(CELL.w, CELL.h);
            Object.assign(art.A, {
              g: canvas,
              R: row.R,
              sr: 5,
              v: shape,
              tall,
              cx: CELL.cx + row.dx,
              gy: CELL.gy + row.dy,
              color,
            });
            variant.draw(
              wrapKit(art.A, { isolate: row.isolate, pin: row.pin, glow: sel, force: row.force }),
              row.from + i,
            );
            if (sel) {
              // The page's own sel variant 2, its slime stubbed out: only its sparks land.
              Object.assign(pages[1].A, {
                g: canvas,
                R: row.kind === "sub" ? SUB_R : 9,
                sr: 5,
                v: shape,
                tall,
                cx: CELL.cx,
                gy: CELL.gy,
                color,
              });
              sparks.draw(
                wrapKit(pages[1].A, { isolate: false, pin: false, glow: false, none: true }),
                i,
              );
            }
            const key = `${shape}|${kind}|${row.id}|${color}|${i}`;
            page.frames[key] = hash(canvas.data);
            port.frames[key] = hash(
              bakeFrame(row.id, i, {
                shape,
                color,
                translucency: TRANSLUCENCY,
                size: row.kind,
                sel,
              }).data,
            );
          }
        }
      }
    }
  }
  // The shapes page's resting sprite against the port's, every shape in every colour.
  const shapesPage = loadShapesPage();
  shapesPage.sprite(0, 9, 0, "#E5484D", false);
  for (const shape of REST_SHAPES) {
    for (const color of shapesPage.COLORS) {
      const key = `rest|${shape}|${color}`;
      page.frames[key] = hashOpaque(shapesPage.sprite(shape, 9, 0, color, false));
      port.frames[key] = hashOpaque(sprite(shape, 9, {}, color, TRANSLUCENCY));
    }
  }
  // The page's `grass(w, h)` draws with its global seed, 7 at load.
  page.grass = hash(pages[1].grass(96, 64).data);
  port.grass = hash(grass(96, 64, 7).data);
  return { colors: pages[1].COLORS, page, port };
}

function main(): void {
  const { page, port } = deriveGoldens();
  const next = JSON.stringify({ translucency: TRANSLUCENCY, ...port }, null, 1);
  if (JSON.stringify(page) !== JSON.stringify(port)) {
    console.error("meadow:golden: the port's frames differ from the art pages' own drawing");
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
