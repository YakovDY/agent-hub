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
 * The walkable field (AD-88 as amended by FB-31): every active project with slimes shares the
 * whole field, so a project with many agents no longer squeezes the others into thin strips
 * (or past the visible edge). Projects stay apart by colour and shape; each slime's home is
 * seeded over the whole field. `regions` keeps one entry per project (all the same rectangle),
 * so homes, wandering, search hops and the carry leash need no other change.
 * Pure: the same input gives the same layout.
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
  const field: Rect = {
    x: INSET.x,
    y: INSET.top,
    w: Math.max(1, width - 2 * INSET.x),
    h: Math.max(1, height - INSET.top - INSET.bottom),
  };
  for (const p of projects) regions.set(p.projectId, field);
  return { scale, width, height, regions };
}

/** A slime's home inside its region, seeded by its session id so it is stable across reloads. */
export function homeIn(region: Rect, sessionId: string): { x: number; y: number } {
  const { fx, fy } = homeFraction(sessionId);
  return { x: region.x + fx * region.w, y: region.y + fy * region.h };
}

/** A session's home as a fraction of the field (the same draws as `homeIn`; FB-58 anchors by it). */
export function homeFraction(sessionId: string): { fx: number; fy: number } {
  const rnd = mulberry32(fnv1a(sessionId));
  return { fx: rnd(), fy: rnd() };
}

/** The walkable field every project shares (FB-31), or null while no project has a slime. */
export function fieldOf(layout: Layout): Rect | null {
  for (const r of layout.regions.values()) return r;
  return null;
}
