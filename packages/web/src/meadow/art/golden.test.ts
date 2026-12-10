import { readFileSync } from "node:fs";
import { PALETTE } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  deriveGoldens,
  GOLDEN_PATH,
  REST_SHAPES,
  TRANSLUCENCY,
} from "../../../scripts/meadow-golden.ts";
import { rowId, rowsOf } from "./bake.ts";
import { WALK_ORDER } from "./walk-frames.ts";

describe("art goldens (AD-85)", () => {
  const derived = deriveGoldens();
  const committed = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as {
    translucency: number;
    rows: Record<string, string>;
    rest: Record<string, string>;
    grass: string;
  };

  it("uses the 12 palette colours of the contract", () => {
    expect(derived.colors).toEqual([...PALETTE]);
  });

  it("the port draws exactly what the art pages' own code draws, every frame", () => {
    expect(derived.port.frames).toEqual(derived.page.frames);
    expect(derived.port.rows).toEqual(derived.page.rows);
    expect(derived.port.rest).toEqual(derived.page.rest);
  });

  it("equals the committed golden.json digest for every shape, atlas kind and row", () => {
    expect(committed.translucency).toBe(TRANSLUCENCY);
    expect(committed.rows).toEqual(derived.port.rows);
    expect(committed.rest).toEqual(derived.port.rest);
    expect(committed.grass).toBe(derived.port.grass);
    // Four shapes of every row of the four atlas kinds (the shadow row only in the plain ones).
    let rows = 0;
    for (const size of ["main", "sub"] as const) {
      for (const sel of [false, true]) {
        rows += rowsOf({
          shape: 0,
          color: "#E5484D",
          translucency: TRANSLUCENCY,
          size,
          sel,
        }).filter((r) => r.id !== "dot").length;
      }
    }
    expect(Object.keys(committed.rows)).toHaveLength(4 * rows);
  });

  it("every shape has every atlas kind, walk, appear and oops rows included, and shapes differ", () => {
    const r = committed.rows;
    for (const shape of [0, 1, 2, 3]) {
      for (const key of [
        `${shape}|main|idle.1`,
        `${shape}|main|idle.2`,
        `${shape}|main-sel|think.2`,
        `${shape}|main|appear.1`,
        `${shape}|main|appear.2`,
        `${shape}|main-sel|oops.1`,
        `${shape}|main|lift-in.3`,
        `${shape}|sub|sub-work.2`,
        `${shape}|sub|lift.2`,
        `${shape}|sub-sel|sub-done.1`,
        `${shape}|main|walk-hop-r.1`,
        `${shape}|main|walk-creep-l.1`,
        `${shape}|main-sel|search-hop-r.1`,
      ]) {
        expect(r[key], key).toBeDefined();
      }
    }
    for (const row of ["idle.1", "idle.2", "appear.2", "oops.1", "walk-hop-r.1"]) {
      const hashes = [0, 1, 2, 3].map((shape) => r[`${shape}|main|${row}`]);
      expect(new Set(hashes).size, row).toBe(4);
    }
  });

  it("the dome's and the cube's resting sprites equal the accepted shapes page in all 12 colours", () => {
    for (const shape of REST_SHAPES) {
      for (const color of PALETTE) expect(committed.rest[`rest|${shape}|${color}`]).toBeDefined();
    }
  });

  it("every walk row is hashed against the round-4 page, and left differs from right", () => {
    const r = committed.rows;
    for (const id of WALK_ORDER) {
      for (const look of ["main", "main-sel"]) {
        expect(r[`0|${look}|${rowId(id, 1)}`], `${look} ${id}`).toBeDefined();
      }
    }
    for (const take of ["walk-hop", "walk-creep", "search-hop"]) {
      expect(r[`0|main|${take}-r.1`]).not.toBe(r[`0|main|${take}-l.1`]);
    }
    expect(r["0|main|walk-hop-r.1"]).not.toBe(r["0|main|walk-creep-r.1"]);
  });
});
