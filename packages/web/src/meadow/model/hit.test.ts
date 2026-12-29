import { describe, expect, it } from "vitest";
import { type AnimId, type BakedAtlas, bakeAtlas, bakeFrame, rowId } from "../art/bake.ts";
import type { BodyStamp } from "../art/kit.ts";
import { type HitBox, hitTest } from "./hit.ts";

const COLOR = "#46A758";
const DOME = 0;
const DROP = 1;
const CUBE = 2;
const EARED = 3;
const atlases = [DOME, DROP, CUBE, EARED].map((shape) =>
  bakeAtlas({ shape, color: COLOR, translucency: 10, part: "base" }),
);

/** A slime as the renderer puts it: its cell, with the bodies of the frame shown. */
function box(id: string, shape: number, x: number, z: number, y = 100, size = 1): HitBox {
  const atlas = atlases[shape] as BakedAtlas;
  const { w, h, ax, ay } = atlas.cell;
  return {
    id,
    x: x - ax * size,
    y: y - ay * size,
    w: w * size,
    h: h * size,
    z,
    size,
    bodies: atlas.anims[rowId("idle", 1)]?.bodies[0] ?? [],
  };
}

describe("a slime is touched on its own body (FB-133)", () => {
  it("a drop's empty corner lets the cube behind it through", () => {
    // The drop stands to the right and nearer; its box covers the cube's right side.
    const boxes = [box("cube", CUBE, 100, 1), box("drop", DROP, 111, 2, 108)];
    expect(hitTest(boxes, 104, 92)).toBe("cube");
    // On the drop itself the nearer one wins.
    expect(hitTest(boxes, 111, 100)).toBe("drop");
  });

  it("takes the shape at every size, and nothing between the ears or in the corners", () => {
    for (const size of [1, 0.5, 2]) {
      const at = (shape: number, dx: number, dy: number) =>
        hitTest([box("s", shape, 100, 1, 100, size)], 100 + dx * size, 100 + dy * size);
      expect(at(CUBE, 0, -5)).toBe("s");
      expect(at(DROP, 0, -5)).toBe("s");
      expect(at(DROP, 7, -16)).toBeNull();
      expect(at(EARED, 0, -15)).toBeNull();
      expect(at(CUBE, 12, -5)).toBeNull();
    }
  });

  it("every frame knows its bodies, and they are drawn there", () => {
    for (const size of ["main", "sub"] as const) {
      const spec = { shape: DROP, color: COLOR, translucency: 10, size };
      const bare: string[] = [];
      for (const [row, anim] of Object.entries(bakeAtlas(spec).anims)) {
        anim?.bodies.forEach((bodies, i) => {
          if (bodies.length === 0) bare.push(row);
          const [id, v] = row.split(".") as [AnimId, string];
          if (i > 0) return;
          const stamps: BodyStamp[] = [];
          const frame = bakeFrame(id, i, spec, Number(v), stamps);
          expect(stamps).toEqual(bodies);
          for (const b of stamps) {
            const u = Math.floor(b.w / 2);
            const y = b.y + b.h - 3;
            expect(b.mask[(b.h - 3) * b.w + u], row).toBe(1);
            if (id !== "appear") {
              expect(frame.data[(y * frame.width + b.x + u) * 4 + 3], row).toBeGreaterThan(0);
            }
          }
        });
      }
      // The dot and the shadow are no slimes; an arrival and an end have frames of puffs alone.
      for (const row of bare)
        expect(row).toMatch(/^(end|appear|shadow|dot|sub-in|sub-done|sub-err)\./);
    }
  });

  it("does not count what flies around a sleeper", () => {
    const sleep = (atlases[DOME] as BakedAtlas).anims[rowId("sleep", 1)];
    const { cell } = atlases[DOME] as BakedAtlas;
    const spec = { shape: DOME, color: COLOR, translucency: 10 };
    let around = 0;
    sleep?.bodies.forEach((bodies, i) => {
      const frame = bakeFrame("sleep", i, spec);
      const one: HitBox = { id: "s", x: 0, y: 0, w: cell.w, h: cell.h, z: 1, bodies };
      for (let y = 0; y < cell.h; y++) {
        for (let x = 0; x < cell.w; x++) {
          const drawn = (frame.data[(y * cell.w + x) * 4 + 3] ?? 0) === 255;
          if (drawn && hitTest([one], x, y) === null) around += 1;
        }
      }
    });
    expect(around).toBeGreaterThan(20);
  });
});
