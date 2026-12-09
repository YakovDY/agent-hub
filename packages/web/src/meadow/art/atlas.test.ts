import { PALETTE } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { type AnimId, type AtlasKind, bakeAtlas, bakeFrame } from "./bake.ts";
import { DOT, drawDot, restTop } from "./dot.ts";
import { ANIM_ORDER, STAND_IN } from "./frames.ts";
import { GESTURE_ORDER, GESTURE_STAND_IN } from "./gesture-frames.ts";
import { CELL } from "./kit.ts";
import { PixelBuffer } from "./pixels.ts";
import { sprite } from "./sprite.ts";
import { SUB_ORDER, SUB_STAND_IN } from "./sub-frames.ts";
import { WALK_ORDER, WALK_STAND_IN } from "./walk-frames.ts";

const KINDS: Array<[AtlasKind, boolean, readonly AnimId[]]> = [
  ["main", false, [...ANIM_ORDER, ...GESTURE_ORDER, ...WALK_ORDER, "dot"]],
  ["main", true, [...ANIM_ORDER, ...GESTURE_ORDER.filter((id) => id !== "shadow"), ...WALK_ORDER]],
  ["sub", false, [...SUB_ORDER, ...GESTURE_ORDER]],
  ["sub", true, [...SUB_ORDER, ...GESTURE_ORDER.filter((id) => id !== "shadow")]],
];
const count = (kind: AtlasKind, id: AnimId): number =>
  id === "dot"
    ? 1
    : id in WALK_STAND_IN
      ? WALK_STAND_IN[id as keyof typeof WALK_STAND_IN].count
      : id in GESTURE_STAND_IN
        ? GESTURE_STAND_IN[id as keyof typeof GESTURE_STAND_IN].count
        : kind === "sub"
          ? SUB_STAND_IN[id as keyof typeof SUB_STAND_IN].count
          : STAND_IN[id as keyof typeof STAND_IN].count;
const px = (b: PixelBuffer, x: number, y: number): number[] => [
  ...b.data.slice((y * b.width + x) * 4, (y * b.width + x) * 4 + 4),
];

describe("atlas art (AD-85)", () => {
  it("no frame of any atlas touches the cell's outer edge, for every shape", () => {
    for (const shape of [0, 1, 2, 3]) {
      for (const [kind, sel, ids] of KINDS) {
        for (const id of ids) {
          for (let i = 0; i < count(kind, id); i++) {
            const f = bakeFrame(id, i, {
              shape,
              color: "#46A758",
              translucency: 10,
              size: kind,
              sel,
            });
            for (let x = 0; x < CELL.w; x++) {
              expect(px(f, x, 0)[3], `${shape} ${kind}${sel} ${id} ${i} top`).toBe(0);
              expect(px(f, x, CELL.h - 1)[3], `${shape} ${kind}${sel} ${id} ${i} bottom`).toBe(0);
            }
            for (let y = 0; y < CELL.h; y++) {
              expect(px(f, 0, y)[3], `${shape} ${kind}${sel} ${id} ${i} left`).toBe(0);
              expect(px(f, CELL.w - 1, y)[3], `${shape} ${kind}${sel} ${id} ${i} right`).toBe(0);
            }
          }
        }
      }
    }
  }, 60_000); // bakes every frame of every atlas kind for four shapes: slow under full-suite load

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

  it("the sub atlas is 12 rows of 8 cells; the selected main atlas has no dot or shadow row", () => {
    const sub = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, size: "sub" });
    expect([sub.width, sub.height]).toEqual([432, 12 * CELL.h]);
    expect(Object.keys(sub.anims)).toEqual([...SUB_ORDER, ...GESTURE_ORDER]);
    const sel = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10, sel: true });
    expect(sel.anims.dot).toBeUndefined();
    expect(sel.anims.shadow).toBeUndefined();
    expect(sel.anims.slam?.count).toBe(8);
    const main = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10 });
    expect(main.anims.dot?.count).toBe(1);
    expect(main.height).toBe(
      (ANIM_ORDER.length + GESTURE_ORDER.length + WALK_ORDER.length + 1) * CELL.h,
    );
    expect(main.height).toBe(22 * CELL.h);
    expect(main.height).toBe(1364);
    expect(sel.anims["walk-hop-r"]?.count).toBe(8);
    expect(sub.anims["walk-hop-r"]).toBeUndefined();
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
