/** The four accepted slime shapes of `slime-animations-1.html` (AD-85); the meadow draws dome only until story 4. */

export interface ShapeSpec {
  name: string;
  tall: number;
  face: number;
}

export const SHAPES: readonly ShapeSpec[] = [
  { name: "dome", tall: 1.5, face: 0.4 },
  { name: "drop", tall: 2.05, face: 0.3 },
  { name: "cube", tall: 1.5, face: 0.46 },
  { name: "eared", tall: 1.3, face: 0.42 },
];

/** Half-width (0..1) of each body at height h (0 ground, 1 top). */
export const width: ReadonlyArray<(h: number) => number> = [
  (h) => Math.max(0, 1 - h ** 2.5) ** 0.5 * (h < 0.14 ? 0.92 + (0.08 * h) / 0.14 : 1),
  (h) =>
    h < 0.3
      ? 0.8 + 0.2 * Math.sin(((h / 0.3) * Math.PI) / 2)
      : Math.cos((((h - 0.3) / 0.7) * Math.PI) / 2) ** 1.35 + 0.03,
  (h) => 0.93 * Math.max(0, 1 - Math.abs(2 * h - 1) ** 5) ** (1 / 5),
  (h) => Math.max(0, 1 - h ** 2.1) ** 0.5 * (h < 0.16 ? 0.93 + (0.07 * h) / 0.16 : 1),
];

export const BAYER: ReadonlyArray<readonly number[]> = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];
