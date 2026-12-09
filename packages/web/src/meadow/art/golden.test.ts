import { readFileSync } from "node:fs";
import { PALETTE } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  deriveGoldens,
  GOLDEN_PATH,
  REST_SHAPES,
  TRANSLUCENCY,
} from "../../../scripts/meadow-golden.ts";
import { ANIM_ORDER, STAND_IN } from "./frames.ts";
import { GESTURE_ORDER, GESTURE_STAND_IN } from "./gesture-frames.ts";
import { SUB_ORDER, SUB_STAND_IN } from "./sub-frames.ts";
import { WALK_ORDER, WALK_STAND_IN } from "./walk-frames.ts";

describe("art goldens (AD-85)", () => {
  const derived = deriveGoldens();
  const committed = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as {
    translucency: number;
    frames: Record<string, string>;
    grass: string;
  };

  it("uses the 12 palette colours of the contract", () => {
    expect(derived.colors).toEqual([...PALETTE]);
  });

  it("the port draws exactly what the art page's own code draws", () => {
    expect(derived.port).toEqual(derived.page);
  });

  it("equals the committed golden.json for every colour and frame", () => {
    expect(committed.translucency).toBe(TRANSLUCENCY);
    expect(committed.frames).toEqual(derived.port.frames);
    expect(committed.grass).toBe(derived.port.grass);
    const status =
      ANIM_ORDER.reduce((n, id) => n + STAND_IN[id].count, 0) +
      SUB_ORDER.reduce((n, id) => n + SUB_STAND_IN[id].count, 0);
    // Gesture rows: five animated rows in plain and selected looks, one shadow frame in plain.
    const animated = GESTURE_ORDER.filter((id) => id !== "shadow").reduce(
      (n, id) => n + GESTURE_STAND_IN[id].count,
      0,
    );
    // Walk rows (round 4): main atlases only, plain and selected.
    const walking = WALK_ORDER.reduce((n, id) => n + WALK_STAND_IN[id].count, 0);
    // Four shapes of every frame, plus the dome's and the cube's resting sprites from the shapes page.
    expect(Object.keys(committed.frames)).toHaveLength(
      4 * 12 * (2 * status + 2 * 2 * animated + 2 + 2 * walking) + REST_SHAPES.length * 12,
    );
  });

  it("every shape has every atlas kind, walk rows included, and shapes differ from each other", () => {
    const f = committed.frames;
    for (const shape of [0, 1, 2, 3]) {
      for (const key of [
        `${shape}|main|idle|#E5484D|0`,
        `${shape}|main-sel|idle|#E5484D|0`,
        `${shape}|sub|sub-work|#E5484D|0`,
        `${shape}|sub-sel|sub-work|#E5484D|0`,
        `${shape}|main|walk-hop-r|#E5484D|0`,
        `${shape}|main|walk-creep-l|#E5484D|0`,
        `${shape}|main-sel|search-hop-r|#E5484D|0`,
      ]) {
        expect(f[key], key).toBeDefined();
      }
    }
    for (const row of ["idle|#E5484D|0", "walk-hop-r|#E5484D|3", "walk-creep-l|#E5484D|3"]) {
      const hashes = [0, 1, 2, 3].map((shape) => f[`${shape}|main|${row}`]);
      expect(new Set(hashes).size, row).toBe(4);
    }
  });

  it("the dome's and the cube's resting sprites equal the accepted shapes page in all 12 colours", () => {
    const f = committed.frames;
    for (const shape of REST_SHAPES) {
      for (const color of PALETTE) expect(f[`rest|${shape}|${color}`]).toBeDefined();
    }
    expect(derived.page.frames).toEqual(derived.port.frames);
  });

  it("every walk row is hashed against the round-4 page, and left differs from right", () => {
    const f = committed.frames;
    for (const id of WALK_ORDER) {
      for (const look of ["main", "main-sel"]) {
        expect(f[`0|${look}|${id}|#E5484D|0`], `${look} ${id}`).toBeDefined();
      }
    }
    for (const take of ["walk-hop", "walk-creep", "search-hop"]) {
      for (let i = 0; i < 8; i++) {
        expect(f[`0|main|${take}-r|#E5484D|${i}`]).not.toBe(f[`0|main|${take}-l|#E5484D|${i}`]);
      }
    }
    // The hop and the creep are different animations.
    expect(f["0|main|walk-hop-r|#E5484D|3"]).not.toBe(f["0|main|walk-creep-r|#E5484D|3"]);
  });
});
