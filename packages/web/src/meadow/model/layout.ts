import { fnv1a, mulberry32 } from "./prng.ts";

/** Art-pixel size of one main slime's cell footprint used for the coverage rule (AD-88). */
export const SLIME_FOOTPRINT = { w: 24, h: 20 } as const;
export const COVERAGE = 0.35;

export interface ProjectCount {
  projectId: string;
  name: string;
  /** Main slimes of this project. */
  count: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  /** Integer scale: CSS px per art px. */
  scale: number;
  /** Field size in art px. */
  width: number;
  height: number;
  /** Where a slime of each project may stand (the ground point), art px. */
  regions: ReadonlyMap<string, Rect>;
}

/** Inset of the walkable area inside a region: x on each side, top, bottom (art px). */
export const INSET = { x: 12, top: 42, bottom: 4 } as const;

/** The largest integer `s ≤ slimeScale` at which `n` footprints cover ≤35% of the field; min 1. */
export function chooseScale(n: number, cssW: number, cssH: number, slimeScale: number): number {
  for (let s = Math.max(1, Math.floor(slimeScale)); s > 1; s--) {
    const area = Math.floor(cssW / s) * Math.floor(cssH / s);
    if (n * SLIME_FOOTPRINT.w * SLIME_FOOTPRINT.h <= COVERAGE * area) return s;
  }
  return 1;
}

/**
 * Project regions (AD-88): active projects with slimes sorted by name then id, `rows =
 * ceil(sqrt(P))`, filled row by row; row height ∝ Σ(count+1), cell width ∝ count+1 in the row.
 * Pure: the same input gives the same regions.
 */
export function computeLayout(
  projects: readonly ProjectCount[],
  cssW: number,
  cssH: number,
  slimeScale: number,
): Layout {
  const total = projects.reduce((sum, p) => sum + p.count, 0);
  const scale = chooseScale(total, cssW, cssH, slimeScale);
  const width = Math.max(1, Math.floor(cssW / scale));
  const height = Math.max(1, Math.floor(cssH / scale));
  const regions = new Map<string, Rect>();
  const sorted = [...projects].sort(
    (a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId),
  );
  const P = sorted.length;
  if (P === 0) return { scale, width, height, regions };
  const rows = Math.ceil(Math.sqrt(P));
  const perRow = Math.ceil(P / rows);
  const rowGroups: ProjectCount[][] = [];
  for (let i = 0; i < P; i += perRow) rowGroups.push(sorted.slice(i, i + perRow));
  const weight = (group: ProjectCount[]) => group.reduce((sum, p) => sum + p.count + 1, 0);
  const totalWeight = rowGroups.reduce((sum, g) => sum + weight(g), 0);
  let y = 0;
  for (const group of rowGroups) {
    const rowH = (height * weight(group)) / totalWeight;
    const groupWeight = weight(group);
    let x = 0;
    for (const p of group) {
      const cellW = (width * (p.count + 1)) / groupWeight;
      const wx = x + INSET.x;
      const wy = y + INSET.top;
      regions.set(p.projectId, {
        x: wx,
        y: wy,
        w: Math.max(1, cellW - 2 * INSET.x),
        h: Math.max(1, rowH - INSET.top - INSET.bottom),
      });
      x += cellW;
    }
    y += rowH;
  }
  return { scale, width, height, regions };
}

/** A slime's home inside its region, seeded by its session id so it is stable across reloads. */
export function homeIn(region: Rect, sessionId: string): { x: number; y: number } {
  const rnd = mulberry32(fnv1a(sessionId));
  return { x: region.x + rnd() * region.w, y: region.y + rnd() * region.h };
}
