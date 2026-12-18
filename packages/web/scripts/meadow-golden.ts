/**
 * Golden pixel hashes for the meadow art (AD-85). Runs the art pages' own drawing code
 * (`slime-animations-1.html` to `-8.html`, each cut at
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
import { PLOT_H } from "../src/meadow/art/appear-frames.ts";
import { type AnimId, type AtlasKind, bakeFrame, rowId, SUB_R } from "../src/meadow/art/bake.ts";
import { createDocumentShim } from "../src/meadow/art/canvas-shim.ts";
import { ANIM_ORDER } from "../src/meadow/art/frames.ts";
import {
  type ForceKeys,
  GESTURE_ORDER,
  GESTURE_VARIANTS,
} from "../src/meadow/art/gesture-frames.ts";
import { grass } from "../src/meadow/art/grass.ts";
import { CELL } from "../src/meadow/art/kit.ts";
import { PixelBuffer } from "../src/meadow/art/pixels.ts";
import { SHAPES } from "../src/meadow/art/shapes.ts";
import { clearSpriteCache, sprite } from "../src/meadow/art/sprite.ts";
import { SUB_ORDER } from "../src/meadow/art/sub-frames.ts";
import { SUB_VARIANTS, VARIANTS } from "../src/meadow/art/variants.ts";
import { WAIT_PART_ORDER } from "../src/meadow/art/wait-frames.ts";
import { sampleTc, WALK_ORDER, WALK_STAND_IN } from "../src/meadow/art/walk-frames.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../../..");
const ART_DIR = "_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes";
export const ART_PAGE = join(ROOT, ART_DIR, "slime-animations-1.html");
export const ART_PAGE_2 = join(ROOT, ART_DIR, "slime-animations-2.html");
/** Round 2 holds the lift variants, round 3 the appear takes, round 5 the tool-error takes. */
export const ART_PAGE_3 = join(ROOT, ART_DIR, "slime-animations-3.html");
export const ART_PAGE_5 = join(ROOT, ART_DIR, "slime-animations-5.html");
/** Rounds 6 and 7: the waiting-on-background takes (FB-54 part 2). */
export const ART_PAGE_6 = join(ROOT, ART_DIR, "slime-animations-6.html");
export const ART_PAGE_7 = join(ROOT, ART_DIR, "slime-animations-7.html");
/** Round 8: the yawn takes before the walk to the dormitory (FB-58 S3). */
export const ART_PAGE_8 = join(ROOT, ART_DIR, "slime-animations-8.html");
/** Round 4: the half-size sleep Z (`SPR.z2`, `sleepFrame("z2")`) and the walk takes (`walkFrame`, `searchFrame`). */
export const ART_PAGE_4 = join(ROOT, ART_DIR, "slime-animations-4.html");
/** The accepted shapes page: its own rest sprite is hashed against the port's (story 4). */
export const SHAPES_PAGE = join(ROOT, ART_DIR, "slime-shapes-2.html");
export const GOLDEN_PATH = join(here, "../src/meadow/art/golden.json");
export const TRANSLUCENCY = 10;

export interface Goldens {
  /**
   * `<shape>|<main|main-sel|sub|sub-sel>|<anim>.<variant>|<colour>|<frame>` → sha256(rgba).slice(0, 16),
   * for shape 0..3 (dome, drop, cube, eared). Held in memory only: page equals port is checked
   * for every one of them on every run.
   */
  frames: Record<string, string>;
  /**
   * The committed form (story 5, technical decision 4): one digest per `<shape>|<kind>|<row>`,
   * over every colour and frame of the row in order.
   */
  rows: Record<string, string>;
  /** `rest|<shape>|<colour>` → the resting sprite of the dome and the cube, as the shapes page draws it. */
  rest: Record<string, string>;
  grass: string;
}

const hash = (data: Uint8ClampedArray | string): string =>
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
  /** Rounds 6 and 7: the page's takes (`FRAME`: `frame(t)`) and parts (`PART`: `draw(i, n)`) by name. */
  takes: Record<string, unknown>;
  grass(w: number, h: number): PixelBuffer;
  setClear(value: number): void;
}

/** The names of the round-6 takes and round-7 parts the golden run reads from their pages. */
const TAKE_NAMES = [
  "fishTake",
  "sproutTake",
  "snailTake",
  "nervous",
  "watchLook",
  "spyIn",
  "spyAround",
  "spyUser",
  "spyOut",
  "alarmStart",
  "alarmWait",
  "alarmEnd",
];

/** Loads an art page's drawing code (everything before the page wiring) into a vm. */
function loadPage(file: string): PageArt {
  const html = readFileSync(file, "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error("no <script> in the art page");
  const cut = script.indexOf("// ---- Page wiring");
  if (cut < 0) throw new Error("art page has no '// ---- Page wiring' marker");
  const names = TAKE_NAMES.map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`);
  // Round 8 has its takes as `TAKES` drawn by `yawnDraw(take, i)`: they join the takes by name.
  names.push(
    'yawnWide: typeof TAKES === "undefined" ? undefined : {n: NY, fps: FPSY, draw: (i) => yawnDraw(TAKES[0], i)}',
    'yawnNod: typeof TAKES === "undefined" ? undefined : {n: NY, fps: FPSY, draw: (i) => yawnDraw(TAKES[2], i)}',
  );
  const code = `${script.slice(0, cut)}\nglobalThis.__art = {COLORS, GROUPS, A, shadow, takes: {${names.join(", ")}}, sleepFrame: typeof sleepFrame === "undefined" ? undefined : sleepFrame, walkFrame: typeof walkFrame === "undefined" ? undefined : walkFrame, searchFrame: typeof searchFrame === "undefined" ? undefined : searchFrame, walkTimes: typeof PAUSE === "undefined" || typeof LEG === "undefined" ? undefined : {PAUSE, LEG}, grass: (w, h) => { seed = 7; return grass(w, h); }, setClear: (v) => { clear = v; cache.clear(); }};\n}`;
  const context = createContext({ document: createDocumentShim() });
  runInContext(code, context);
  return (context as unknown as { __art: PageArt }).__art;
}

interface Row {
  kind: AtlasKind;
  id: AnimId;
  count: number;
  fps: number;
  file: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** The row's variant number (from 1); the row id is `<id>.<v>`. */
  v: number;
  group: string;
  variant: number;
  /** `A.R` and the shift of the kit's ground point the page variant is drawn with. */
  R: number;
  /** The page kit's `A.sr`; 5 unless a main row compares with a subagent page variant (`pageKit`). */
  sr: number;
  dx: number;
  dy: number;
  /** Subagent rows: drop the parent's slime and the ring from the page's own drawing. */
  isolate: boolean;
  /** `sub-work`: the page circles the subagent around the parent; the port stands it at the point. */
  pin: boolean;
  /** `sub-work` 3: only the page's leader subagent is kept, and its effects shift with the pin. */
  follow: boolean;
  /** Gesture rows: the page frame that frame 0 is, and the keys forced on every slime call. */
  from: number;
  force?: ForceKeys;
}

function rows(): Row[] {
  const out: Row[] = [];
  const base = { R: 9, sr: 5, dx: 0, dy: 0, isolate: false, pin: false, follow: false, from: 0 };
  for (const id of [
    ...ANIM_ORDER,
    "appear",
    "oops",
    "yawn",
    "think-out",
    ...WAIT_PART_ORDER,
  ] as const) {
    VARIANTS[id].forEach((d, k) => {
      out.push({
        ...base,
        kind: "main",
        id,
        v: k + 1,
        count: d.count,
        fps: d.fps,
        file: d.page.file ?? 1,
        group: d.page.id,
        variant: d.page.variant,
      });
    });
  }
  for (const id of SUB_ORDER) {
    SUB_VARIANTS[id].forEach((d, k) => {
      out.push({
        ...base,
        kind: "sub",
        id,
        v: k + 1,
        count: d.count,
        fps: d.fps,
        file: d.page.file,
        group: d.page.id,
        variant: d.page.variant,
        R: d.R,
        dx: d.anchor.dx,
        dy: d.anchor.dy,
        isolate: d.page.isolate,
        // The page circles the subagent around the parent; the port stands it at the point.
        pin: id === "sub-work" || (id === "sub-done" && k === 0),
        follow: id === "sub-work" && k === 1,
      });
    });
  }
  for (const id of WALK_ORDER) {
    const d = WALK_STAND_IN[id];
    out.push({
      ...base,
      kind: "main",
      id,
      v: 1,
      count: d.count,
      fps: d.fps,
      file: 4,
      group: d.page.id,
      variant: d.page.variant,
    });
  }
  for (const kind of ["main", "sub"] as const) {
    for (const id of GESTURE_ORDER) {
      GESTURE_VARIANTS[id].forEach((d, k) => {
        out.push({
          ...base,
          kind,
          id,
          v: k + 1,
          count: d.count,
          fps: d.fps,
          file: d.page.file ?? 1,
          group: d.page.id,
          variant: d.page.variant,
          R: kind === "main" ? 9 : SUB_R,
          from: d.page.from,
          force: d.force,
        });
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
  o: {
    isolate: boolean;
    pin: boolean;
    glow: boolean;
    none?: boolean;
    force?: ForceKeys;
    /** Keep only the page's leader subagent of frame `frame`; effects shift with its pin. */
    follow?: { frame: number };
  },
): object {
  const shift = { x: 0, y: 0 };
  return new Proxy(real, {
    get(target, prop) {
      if (prop === "fx" && o.follow) {
        return (name: string, arg: unknown, x: number, y: number, sc?: number) =>
          real.fx(name, arg, x + shift.x, y + shift.y, sc);
      }
      if (prop === "slime") {
        return (call: Page = {}) => {
          if (o.none) return { x: 0, y: 0, top: 0, topx: 0 };
          const isSub = call.R !== undefined;
          if (o.follow && isSub) {
            // The page's leader (k = 0) leans by -.12 sin a; the other subagents are dropped.
            const a = (o.follow.frame / 8) * Math.PI * 2;
            if (Math.abs((call.lean ?? 0) + 0.12 * Math.sin(a)) > 1e-9) {
              return { x: 0, y: 0, top: 0, topx: 0 };
            }
            shift.x = real.cx - call.ax;
            shift.y = real.gy - call.ay;
          }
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

/**
 * A round-3 variant (the appear takes): its draw functions use the page's global `A`, not the kit
 * they are given, so the selected look's glow is forced by wrapping `A.slime` for the call.
 */
function viaGlobalKit(
  art: PageArt,
  variant: PageArt["GROUPS"][number]["variants"][number] | undefined,
  force?: ForceKeys,
): PageArt["GROUPS"][number]["variants"][number] | undefined {
  if (variant === undefined) return undefined;
  return {
    ...variant,
    draw: (kit, i) => {
      const glow = (kit as Page).__glow === true;
      const orig = art.A.slime;
      art.A.slime = (call: Page = {}) =>
        orig.call(art.A, { ...call, ...force, ...(glow ? { glow: [1, 3] } : {}) });
      try {
        variant.draw(kit, i);
      } finally {
        art.A.slime = orig;
      }
    },
  };
}

/**
 * A round-5 variant (`oops`, `dizzy`), drawn by the page's own `frame(t)` through its `A`: the glow of the
 * selected look is forced by wrapping `A.slime` for the call. An oops take plays 8 frames at 10 fps; a variant may give its own `n` and `fps`.
 */
function roundFive(
  art: PageArt,
  group: string,
  variant: number,
  force?: ForceKeys,
): PageArt["GROUPS"][number]["variants"][number] {
  const page = art.GROUPS.find((g) => g.id === group)?.variants[variant] as unknown as
    | { n?: number; fps?: number; frame(t: number): { draw: () => void } }
    | undefined;
  if (page === undefined) throw new Error(`round 5 has no ${group} variant ${variant}`);
  const fps = page.fps ?? 10;
  return {
    n: page.n ?? 8,
    fps,
    draw: (kit, i) => {
      const glow = (kit as Page).__glow === true;
      const orig = art.A.slime;
      art.A.slime = (call: Page = {}) =>
        orig.call(art.A, { ...call, ...force, ...(glow ? { glow: [1, 3] } : {}) });
      try {
        page.frame((i + 0.01) / fps).draw();
      } finally {
        art.A.slime = orig;
      }
    },
  };
}

/**
 * A round-6 take (`FRAME(n, fps, draw)`: `frame(t)` returns the frame to draw) or a round-7 part
 * (`PART`: `draw(i, n)`), drawn through the page's global `A` by name; the glow of the selected
 * look is forced by wrapping `A.slime` for the call.
 */
function roundSixSeven(art: PageArt, name: string): PageArt["GROUPS"][number]["variants"][number] {
  const page = art.takes[name] as
    | {
        n: number;
        fps: number;
        frame?(t: number): { draw: () => void };
        draw?(i: number, n: number): void;
      }
    | undefined;
  if (page === undefined) throw new Error(`the page has no take or part ${name}`);
  return {
    n: page.n,
    fps: page.fps,
    draw: (kit, i) => {
      const glow = (kit as Page).__glow === true;
      const orig = art.A.slime;
      art.A.slime = (call: Page = {}) => orig.call(art.A, glow ? { ...call, glow: [1, 3] } : call);
      try {
        if (page.frame) page.frame((i + 0.01) / page.fps).draw();
        else page.draw?.(i, page.n);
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
  const pages = {
    1: loadPage(ART_PAGE),
    2: loadPage(ART_PAGE_2),
    3: loadPage(ART_PAGE_3),
    4: loadPage(ART_PAGE_4),
    5: loadPage(ART_PAGE_5),
    6: loadPage(ART_PAGE_6),
    7: loadPage(ART_PAGE_7),
    8: loadPage(ART_PAGE_8),
  };
  for (const art of Object.values(pages)) art.setClear(TRANSLUCENCY / 100);
  clearSpriteCache();
  const sparks = pages[1].GROUPS.find((g) => g.id === "sel")?.variants[1];
  if (sparks === undefined) throw new Error("page has no sel variant 2");
  const page: Goldens = { frames: {}, rows: {}, rest: {}, grass: "" };
  const port: Goldens = { frames: {}, rows: {}, rest: {}, grass: "" };
  const pageRows = new Map<string, string[]>();
  const portRows = new Map<string, string[]>();
  // `GOLDEN_ONLY=think.2,end.3` limits a run to those rows (a dev aid; the committed digests need all).
  const only = process.env.GOLDEN_ONLY?.split(",");
  for (const row of rows()) {
    if (only !== undefined && !only.includes(rowId(row.id, row.v))) continue;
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
          : row.file >= 6
            ? roundSixSeven(art, row.group)
            : row.file === 5
              ? roundFive(art, row.group, row.variant, row.force)
              : row.file === 3 || (row.file === 2 && row.group === "lift")
                ? viaGlobalKit(
                    art,
                    art.GROUPS.find((g) => g.id === row.group)?.variants[row.variant],
                    row.force,
                  )
                : art.GROUPS.find((g) => g.id === row.group)?.variants[row.variant];
    if (variant === undefined) throw new Error(`page has no ${row.group} variant ${row.variant}`);
    if (
      row.from + row.count > variant.n ||
      (row.file >= 6 && row.count !== variant.n) ||
      variant.fps !== row.fps
    ) {
      throw new Error(`${row.id}.${row.v}: the port's frame count or fps differs from the page`);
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
              W: CELL.w,
              H: PLOT_H,
              sr: row.sr,
              v: shape,
              tall,
              cx: CELL.cx + row.dx,
              gy: CELL.gy + row.dy,
              color,
            });
            variant.draw(
              wrapKit(art.A, {
                isolate: row.isolate,
                pin: row.pin,
                glow: sel,
                force: row.force,
                follow: row.follow ? { frame: row.from + i } : undefined,
              }),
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
            const rowKey = `${shape}|${kind}|${rowId(row.id, row.v)}`;
            const key = `${rowKey}|${color}|${i}`;
            const pageHash = hash(canvas.data);
            const portHash = hash(
              bakeFrame(
                row.id,
                i,
                { shape, color, translucency: TRANSLUCENCY, size: row.kind, sel },
                row.v,
              ).data,
            );
            page.frames[key] = pageHash;
            port.frames[key] = portHash;
            pageRows.set(rowKey, [...(pageRows.get(rowKey) ?? []), pageHash]);
            portRows.set(rowKey, [...(portRows.get(rowKey) ?? []), portHash]);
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
      page.rest[key] = hashOpaque(shapesPage.sprite(shape, 9, 0, color, false));
      port.rest[key] = hashOpaque(sprite(shape, 9, {}, color, TRANSLUCENCY));
    }
  }
  for (const [key, list] of pageRows) page.rows[key] = hash(list.join(","));
  for (const [key, list] of portRows) port.rows[key] = hash(list.join(","));
  // The page's `grass(w, h)` draws with its global seed, 7 at load.
  page.grass = hash(pages[1].grass(96, 64).data);
  port.grass = hash(grass(96, 64, 7).data);
  return { colors: pages[1].COLORS, page, port };
}

/** The first frame at which the port differs from the art pages' own drawing, for the report. */
function firstDifference(page: Goldens, port: Goldens): string {
  for (const key of Object.keys(page.frames)) {
    if (page.frames[key] !== port.frames[key]) {
      const [shape, kind, row, color, frame] = key.split("|");
      return `shape ${shape}, ${kind}, ${row}, colour ${color}, frame ${frame}`;
    }
  }
  return "a resting sprite or the grass";
}

function main(): void {
  const { page, port } = deriveGoldens();
  const next = { translucency: TRANSLUCENCY, rows: port.rows, rest: port.rest, grass: port.grass };
  if (JSON.stringify(page) !== JSON.stringify(port)) {
    console.error(
      `meadow:golden: the port's frames differ from the art pages' own drawing (first: ${firstDifference(page, port)})`,
    );
    process.exit(1);
  }
  if (process.argv.includes("--check")) {
    let committed: Record<string, unknown> | null = null;
    try {
      committed = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Record<string, unknown>;
    } catch {
      // Missing or unreadable file counts as drift.
    }
    const rowsNow = next.rows;
    const rowsThen = (committed?.rows ?? {}) as Record<string, string>;
    const drift = Object.keys({ ...rowsNow, ...rowsThen }).find((k) => rowsNow[k] !== rowsThen[k]);
    const same =
      committed !== null &&
      drift === undefined &&
      JSON.stringify(committed.rest) === JSON.stringify(next.rest) &&
      committed.grass === next.grass;
    if (!same) {
      console.error(
        `meadow:golden: drift against golden.json${drift === undefined ? "" : ` (first row: ${drift})`} (run npm run meadow:golden)`,
      );
      process.exit(1);
    }
    console.log("meadow:golden: no drift");
    return;
  }
  writeFileSync(GOLDEN_PATH, `${JSON.stringify(next, null, 1)}\n`);
  console.log(
    `meadow:golden: wrote ${Object.keys(port.rows).length} row digests over ${Object.keys(port.frames).length} frames`,
  );
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
