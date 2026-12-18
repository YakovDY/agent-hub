import { PALETTE } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  type AtlasKind,
  type AtlasSpec,
  bakeAtlas,
  bakeFrame,
  isExtraRow,
  rowId,
  rowsOf,
} from "./bake.ts";
import { DOT, drawDot, restTop } from "./dot.ts";
import { GESTURE_ORDER } from "./gesture-frames.ts";
import { CELL } from "./kit.ts";
import { PixelBuffer } from "./pixels.ts";
import { sprite } from "./sprite.ts";
import { SUB_ORDER } from "./sub-frames.ts";
import { variantCount } from "./variants.ts";

/** The four atlas kinds: size and look. */
const KINDS: ReadonlyArray<[AtlasKind, boolean]> = [
  ["main", false],
  ["main", true],
  ["sub", false],
  ["sub", true],
];
const px = (b: PixelBuffer, x: number, y: number): number[] => [
  ...b.data.slice((y * b.width + x) * 4, (y * b.width + x) * 4 + 4),
];

describe("atlas art (AD-85)", () => {
  it("no frame of any row of any atlas touches the cell's outer edge, for every shape", () => {
    for (const shape of [0, 1, 2, 3]) {
      for (const [kind, sel] of KINDS) {
        const spec: AtlasSpec = { shape, color: "#46A758", translucency: 10, size: kind, sel };
        for (const { id, v, count } of rowsOf(spec)) {
          for (let i = 0; i < count; i++) {
            const f = bakeFrame(id, i, spec, v);
            const at = `${shape} ${kind}${sel} ${rowId(id, v)} ${i}`;
            for (let x = 0; x < CELL.w; x++) {
              expect(px(f, x, 0)[3], `${at} top`).toBe(0);
              expect(px(f, x, CELL.h - 1)[3], `${at} bottom`).toBe(0);
            }
            for (let y = 0; y < CELL.h; y++) {
              expect(px(f, 0, y)[3], `${at} left`).toBe(0);
              // The props of round 6 («Вудка»: puddle and ripples, «Равлик-кур'єр»: the snail) reach
              // the last column: the page's own art, which its 56 px cell (the production cell) clips
              // the same way.
              const prop = id === "wait-shell" && (v === 1 || v === 4);
              if (!prop) expect(px(f, CELL.w - 1, y)[3], `${at} right`).toBe(0);
            }
          }
        }
      }
    }
  }, 180_000); // bakes every frame of every row for four shapes: slow under full-suite load

  it("the alpha mask of every row does not depend on the colour (one shape, three colours)", () => {
    const colors = [PALETTE[0], PALETTE[5], PALETTE[11]];
    const spec = (color: string): AtlasSpec => ({ shape: 2, color, translucency: 10 });
    for (const { id, v, count } of rowsOf(spec(PALETTE[0]))) {
      for (let i = 0; i < count; i += 3) {
        const alpha = (color: string) => {
          const f = bakeFrame(id, i, spec(color), v);
          return Array.from({ length: f.data.length / 4 }, (_, j) => f.data[j * 4 + 3]);
        };
        const first = alpha(colors[0] as string);
        for (const color of colors) expect(alpha(color), `${rowId(id, v)} ${i}`).toEqual(first);
      }
    }
  }, 120_000);

  it("the alpha mask of a frame does not depend on the colour", () => {
    const alphaOf = (color: string, shape: number) => {
      const f = bakeFrame("walk-hop-r", 3, { shape, color, translucency: 10 });
      return Array.from({ length: f.data.length / 4 }, (_, i) => f.data[i * 4 + 3]);
    };
    for (const shape of [0, 3]) {
      const first = alphaOf(PALETTE[0], shape);
      for (const color of PALETTE) expect(alphaOf(color, shape)).toEqual(first);
    }
  });

  it("body alpha is 230 at 10%, glow and spark pixels are 255", () => {
    const f = bakeFrame("idle", 0, { shape: 0, color: "#46A758", translucency: 10, sel: true });
    const alphas = new Set<number>();
    let glow = 0;
    for (let i = 0; i < f.data.length; i += 4) {
      const a = f.data[i + 3] as number;
      if (a === 0) continue;
      alphas.add(a);
      const rgb = `${f.data[i]},${f.data[i + 1]},${f.data[i + 2]}`;
      if (rgb === "255,233,138" || rgb === "255,205,64") {
        glow++;
        expect(a).toBe(255);
      }
    }
    expect(glow).toBeGreaterThan(40);
    // The body is drawn over the opaque glow, so it reads 255 there; the plain frame shows 230.
    const plain = bakeFrame("idle", 0, { shape: 0, color: "#46A758", translucency: 10 });
    const plainAlphas = new Set<number>();
    for (let i = 0; i < plain.data.length; i += 4) {
      plainAlphas.add(plain.data[i + 3] as number);
      expect(`${plain.data[i]},${plain.data[i + 1]},${plain.data[i + 2]}`).not.toBe("255,233,138");
    }
    expect(plainAlphas.has(230)).toBe(true);
    expect(alphas.has(230)).toBe(false);
  });

  it("the bulb's exit row lives in the extra part with think.2, never in the base part (FB-92)", () => {
    const part = (p: "base" | "extra"): string[] =>
      rowsOf({ shape: 0, color: "#0090FF", translucency: 10, part: p }).map((r) =>
        rowId(r.id, r.v),
      );
    expect(part("extra")).toContain("think-out.1");
    expect(part("extra")).toContain("think.2");
    expect(part("base")).not.toContain("think-out.1");
    expect(isExtraRow("think-out", 1)).toBe(true);
    const sub = rowsOf({ shape: 0, color: "#0090FF", translucency: 10, size: "sub" });
    expect(sub.map((r) => r.id)).not.toContain("think-out");
  });

  it("every row of the variant tables exists as <anim>.<n> in the atlas kinds that show it", () => {
    const main = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10 });
    const sub = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, size: "sub" });
    const mainKeys = Object.keys(main.anims);
    for (const [id, n] of [
      ["think", 2],
      ["write", 2],
      ["search", 2],
      ["run", 1],
      ["call", 1],
      ["idle", 2],
      ["sleep", 2],
      ["end", 3],
      ["appear", 2],
      ["oops", 1],
      ["think-out", 1],
      ["lift-in", 3],
      ["lift", 3],
      ["land", 3],
      ["shake", 1],
      ["slam", 1],
      ["dizzy", 1],
      ["lift-dizzy", 3],
    ] as const) {
      expect(variantCount(id, false), id).toBe(n);
      for (let v = 1; v <= n; v++) expect(mainKeys, `${id}.${v}`).toContain(rowId(id, v));
    }
    // A main slime is never `stuck`, and no page-1 lift stand-in is left: the lift rows are page 2's.
    expect(mainKeys.some((k) => k.startsWith("stuck."))).toBe(false);
    expect(main.anims["lift-in.1"]?.count).toBe(9);
    expect(main.anims["lift.1"]?.count).toBe(9);
    expect(main.anims["land.1"]?.count).toBe(4);
    expect(main.anims["appear.1"]?.count).toBe(24);
    expect(main.anims["appear.2"]?.count).toBe(16);
    for (const [id, n] of [
      ["sub-in", 2],
      ["sub-work", 2],
      ["sub-silent", 1],
      ["stuck", 3],
      ["sub-done", 3],
      ["sub-err", 2],
    ] as const) {
      expect(variantCount(id, true), id).toBe(n);
      for (let v = 1; v <= n; v++) {
        expect(Object.keys(sub.anims), `${id}.${v}`).toContain(rowId(id, v));
      }
    }
    expect(SUB_ORDER).toHaveLength(6);
    expect(sub.anims["appear.1"]).toBeUndefined();
    expect(sub.anims["walk-hop-r.1"]).toBeUndefined();
  });

  it("the base, extra and wait atlases together hold every row once, with one cell and anchor", () => {
    for (const [size, sel] of KINDS) {
      const spec: AtlasSpec = { shape: 1, color: "#0090FF", translucency: 10, size, sel };
      const base = bakeAtlas({ ...spec, part: "base" });
      const extra = bakeAtlas({ ...spec, part: "extra" });
      const all = rowsOf(spec).map((r) => rowId(r.id, r.v));
      const wait = bakeAtlas({ ...spec, part: "wait" });
      expect(
        [
          ...Object.keys(base.anims),
          ...Object.keys(extra.anims),
          ...Object.keys(wait.anims),
        ].sort(),
      ).toEqual([...all].sort());
      // The wait part holds the waiting takes of the main atlases only.
      expect(Object.keys(wait.anims).length > 0).toBe(size === "main");
      expect(wait.cell).toEqual(base.cell);
      expect(wait.body).toEqual(base.body);
      expect(base.cell).toEqual(extra.cell);
      expect(base.body).toEqual(extra.body);
      for (const r of rowsOf({ ...spec, part: "base" })) expect(isExtraRow(r.id, r.v)).toBe(false);
      // Rows wrap past 8 frames: every cell lies inside the atlas.
      for (const a of [base, extra, wait]) {
        for (const row of Object.values(a.anims)) {
          for (const [x, y] of row?.cells ?? []) {
            expect(x + a.cell.w).toBeLessThanOrEqual(a.width);
            expect(y + a.cell.h).toBeLessThanOrEqual(a.height);
          }
        }
      }
    }
  });

  it("the selected main atlas has no dot or shadow row, the plain one has both", () => {
    const sel = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, sel: true });
    expect(sel.anims["dot.1"]).toBeUndefined();
    expect(sel.anims["shadow.1"]).toBeUndefined();
    expect(sel.anims["slam.1"]?.count).toBe(8);
    expect(sel.anims["walk-hop-r.1"]?.count).toBe(8);
    const main = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10 });
    expect(main.anims["dot.1"]?.count).toBe(1);
    expect(main.anims["shadow.1"]?.count).toBe(1);
    expect(GESTURE_ORDER).toHaveLength(8);
  });

  it("the body box is the rest sprite plus 1 px, well inside the cell", () => {
    for (const size of ["main", "sub"] as const) {
      const a = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, size });
      const s = sprite(0, size === "sub" ? 5 : 9, {}, "#0090FF", 10);
      expect(a.body.w).toBe(s.width + 2);
      expect(a.body.h).toBe(s.height + 2);
      expect(a.body.x).toBeGreaterThan(0);
      expect(a.body.y).toBeGreaterThan(0);
      expect(a.body.x + a.body.w).toBeLessThan(CELL.w);
      // The ground point is inside the box.
      expect(a.body.y + a.body.h).toBeGreaterThan(CELL.gy);
    }
    const main = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10 });
    const sub = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, size: "sub" });
    expect(sub.body.w).toBeLessThan(main.body.w);
  });

  it("the dot is 5x5, outlined, in the project colour with one highlight, 3 px over the head", () => {
    const g = new PixelBuffer(CELL.w, CELL.h);
    drawDot(g, 0, "#FF0000", 9);
    const lit: Array<[number, number]> = [];
    for (let y = 0; y < CELL.h; y++) {
      for (let x = 0; x < CELL.w; x++) if (px(g, x, y)[3] === 255) lit.push([x, y]);
    }
    expect(lit).toHaveLength(DOT * DOT - 4);
    const xs = lit.map(([x]) => x);
    const ys = lit.map(([, y]) => y);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([CELL.cx - 2, CELL.cx + 2]);
    const bottom = Math.max(...ys);
    expect(bottom).toBe(restTop(0, 9) - 3);
    expect(Math.max(...ys) - Math.min(...ys)).toBe(4);
    const top = Math.min(...ys);
    expect(px(g, CELL.cx - 1, top + 1)).toEqual([255, 255, 255, 255]);
    expect(px(g, CELL.cx, top + 2)).toEqual([255, 0, 0, 255]);
    expect(px(g, CELL.cx, top)).toEqual([0x2b, 0x1b, 0x3d, 255]);
    expect(px(g, CELL.cx - 2, top)).toEqual([0, 0, 0, 0]);
  });

  it("the dot clears every shape's resting body by at least 1 px and stays in the cell", () => {
    for (const shape of [0, 1, 2, 3]) {
      const rest = bakeFrame("idle", 0, { shape, color: "#46A758", translucency: 10 });
      let bodyTop: number = CELL.h;
      for (let y = 0; y < CELL.h && bodyTop === CELL.h; y++) {
        for (let x = 0; x < CELL.w; x++) {
          if ((px(rest, x, y)[3] ?? 0) > 0) {
            bodyTop = y;
            break;
          }
        }
      }
      const g = new PixelBuffer(CELL.w, CELL.h);
      drawDot(g, shape, "#FF0000", 9);
      let dotBottom = -1;
      let dotTop: number = CELL.h;
      for (let y = 0; y < CELL.h; y++) {
        for (let x = 0; x < CELL.w; x++) {
          if ((px(g, x, y)[3] ?? 0) > 0) {
            dotBottom = Math.max(dotBottom, y);
            dotTop = Math.min(dotTop, y);
          }
        }
      }
      expect(bodyTop - dotBottom - 1, `shape ${shape} gap`).toBeGreaterThanOrEqual(1);
      expect(dotTop, `shape ${shape} dot inside`).toBeGreaterThan(0);
    }
  });
});
