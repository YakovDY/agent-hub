import type { Rect } from "./layout.ts";

/** Art px between two slots of a row, and between two rows (FB-58 D3). */
export const DORM_DX = 20;
export const DORM_DY = 14;
/** The closest two slots get: a neighbour in the next row (half a column across, one row down). */
export const SLOT_GAP = Math.hypot(DORM_DX / 2, DORM_DY);
/** A slime farther than this (art px) from its slot yawns first (S3 wires the yawn in). */
export const YAWN_MIN_PX = 40;

export interface Pt {
  x: number;
  y: number;
}

const EPS = 1e-6;
/** Slots are enumerated for at most this many members, whatever the field (a safety bound). */
const MAX_SLOTS = 100_000;

const insideField = (r: Rect, p: Pt): boolean =>
  p.x >= r.x - EPS && p.x <= r.x + r.w + EPS && p.y >= r.y - EPS && p.y <= r.y + r.h + EPS;

/**
 * The first `n` slot points of a pile anchored at `anchor`: a hex grid of `DORM_DX` x `DORM_DY`
 * (odd rows shifted half a column), only the points inside the field, nearest the anchor first,
 * ties by angle. Slot 0 is the anchor itself. Enumerated lazily by growing the box around the
 * anchor, so an anchor in a corner or against an edge simply loses the points outside the field
 * and the pile stretches along the edge and into the field. Fewer than `n` points come back only
 * when the whole field is full.
 */
export function slotPoints(field: Rect, anchor: Pt, n: number): Pt[] {
  const want = Math.min(Math.max(0, n), MAX_SLOTS);
  if (want === 0) return [];
  const far = Math.max(
    Math.hypot(anchor.x - field.x, anchor.y - field.y),
    Math.hypot(anchor.x - field.x - field.w, anchor.y - field.y),
    Math.hypot(anchor.x - field.x, anchor.y - field.y - field.h),
    Math.hypot(anchor.x - field.x - field.w, anchor.y - field.y - field.h),
  );
  for (let k = 1; ; k++) {
    const found: Array<{ p: Pt; d: number; a: number }> = [];
    for (let r = -k; r <= k; r++) {
      const shift = Math.abs(r) % 2 === 1 ? DORM_DX / 2 : 0;
      for (let c = -(2 * k + 1); c <= 2 * k + 1; c++) {
        const p = { x: anchor.x + c * DORM_DX + shift, y: anchor.y + r * DORM_DY };
        if (!insideField(field, p)) continue;
        const dx = p.x - anchor.x;
        const dy = p.y - anchor.y;
        found.push({ p, d: Math.round(Math.hypot(dx, dy) * 1e6), a: Math.atan2(dy, dx) });
      }
    }
    found.sort((a, b) => a.d - b.d || a.a - b.a);
    // Every point within k rows of the anchor is in the box, so the prefix up to k * DORM_DY is
    // complete; past it a point of a row beyond the box could still be nearer.
    const complete = k * DORM_DY;
    const done = k * DORM_DY >= far + DORM_DX;
    const reach = found.filter((f) => f.d / 1e6 <= complete + EPS);
    if (reach.length >= want || done) {
      const take = done ? found : reach;
      return take.slice(0, want).map((f) => f.p);
    }
  }
}

/** Where a field fraction is on the field. */
export const pointOnField = (field: Rect, fx: number, fy: number): Pt => ({
  x: field.x + fx * field.w,
  y: field.y + fy * field.h,
});

const clampTo = (r: Rect, p: Pt): Pt => ({
  x: Math.min(Math.max(p.x, r.x), r.x + r.w),
  y: Math.min(Math.max(p.y, r.y), r.y + r.h),
});

/**
 * The asleep slimes' pile (FB-58): one for the whole field. It has no fixed place: the first
 * slime to fall asleep with no pile founds it where it stands, later sleepers take the free slot
 * nearest the anchor, and the anchor (a fraction of the field, so a resize keeps the pile's
 * place) stays while anyone sleeps there. Slot identity is the index in the nearest-first list;
 * a member keeps its index, holes are never re-packed, and the slot of a slime that woke stays
 * blocked until it has stepped a pitch away. Pure bookkeeping: positions are the scene's and
 * the motion's business.
 */
export class Dormitory {
  /** The pile's place as a fraction of the field, or null while there is no pile. */
  anchor: { fx: number; fy: number } | null = null;
  #field: Rect | null = null;
  readonly #index = new Map<string, number>();
  readonly #owner = new Map<number, string>();
  readonly #blocked = new Map<number, string>();
  #points: Pt[] = [];
  /** Set once the field proved to hold no more points than `#points`. */
  #full = false;

  /** Members: the slimes that hold a slot (resting, yawning or walking to it). */
  get size(): number {
    return this.#index.size;
  }

  get blockedCount(): number {
    return this.#blocked.size;
  }

  has(id: string): boolean {
    return this.#index.has(id);
  }

  indexOf(id: string): number | undefined {
    return this.#index.get(id);
  }

  isBlocked(index: number): boolean {
    return this.#blocked.has(index);
  }

  /** The field changed (a resize, a scale change, a thaw): the points are rebuilt from the fraction. */
  relayout(field: Rect): void {
    this.#field = field;
    this.#points = [];
    this.#full = false;
  }

  anchorPoint(field: Rect | null = this.#field): Pt | null {
    if (this.anchor === null || field === null) return null;
    return pointOnField(field, this.anchor.fx, this.anchor.fy);
  }

  /** The point of slot `index`, or null when there is no pile, no field, or the field is full. */
  pointAt(index: number): Pt | null {
    const field = this.#field;
    const anchor = this.anchorPoint();
    if (field === null || anchor === null || index < 0) return null;
    if (index >= this.#points.length && !this.#full) {
      const n = Math.max(index + 1, Math.min(MAX_SLOTS, this.#points.length * 2), 32);
      this.#points = slotPoints(field, anchor, n);
      this.#full = this.#points.length < n;
    }
    return this.#points[index] ?? null;
  }

  pointOf(id: string): Pt | null {
    const index = this.#index.get(id);
    return index === undefined ? null : this.pointAt(index);
  }

  /** Founds the pile at a field fraction; `id` takes slot 0. Any earlier pile is forgotten. */
  foundFraction(id: string, fx: number, fy: number): void {
    this.#index.clear();
    this.#owner.clear();
    this.#blocked.clear();
    this.#points = [];
    this.#full = false;
    this.anchor = { fx: Math.min(Math.max(fx, 0), 1), fy: Math.min(Math.max(fy, 0), 1) };
    this.#index.set(id, 0);
    this.#owner.set(0, id);
  }

  /** Founds the pile where a slime stands (a ground point, art px). */
  found(id: string, point: Pt, field: Rect): void {
    this.#field = field;
    this.foundFraction(id, (point.x - field.x) / field.w, (point.y - field.y) / field.h);
  }

  /** The lowest free, unblocked slot for `id`, or null when there is no pile or no room. */
  assign(id: string): number | null {
    if (this.anchor === null) return null;
    const have = this.#index.get(id);
    if (have !== undefined) return have;
    for (let i = 0; i < MAX_SLOTS; i++) {
      if (this.#owner.has(i) || this.#blocked.has(i)) continue;
      // With a field known, a slot the field cannot hold does not exist.
      if (this.#field !== null && this.pointAt(i) === null) return null;
      this.#index.set(id, i);
      this.#owner.set(i, id);
      return i;
    }
    return null;
  }

  /**
   * Places a batch in order (oldest first). With no pile, the first founds it at `foundAt` (a
   * field fraction) and the rest take slots nearest it, in order. Returns each id's slot index,
   * null for one that found no room.
   */
  assignBatch(
    ids: readonly string[],
    foundAt: { fx: number; fy: number },
  ): Map<string, number | null> {
    const out = new Map<string, number | null>();
    let rest = ids;
    if (this.anchor === null && ids.length > 0) {
      const first = ids[0] as string;
      this.foundFraction(first, foundAt.fx, foundAt.fy);
      out.set(first, 0);
      rest = ids.slice(1);
    }
    for (const id of rest) out.set(id, this.assign(id));
    return out;
  }

  /** The slime leaves its slot for good (removed, or cancelled before it arrived). */
  release(id: string): void {
    for (const [index, owner] of this.#blocked) if (owner === id) this.#blocked.delete(index);
    const index = this.#index.get(id);
    if (index === undefined) return;
    this.#index.delete(id);
    this.#owner.delete(index);
    if (this.#index.size === 0) {
      // The last member left: the pile dissolves; the next sleeper founds a new one.
      this.anchor = null;
      this.#blocked.clear();
      this.#points = [];
      this.#full = false;
    }
  }

  /** The slime woke or was carried off: its slot frees but stays blocked until it is a pitch away. */
  leave(id: string): void {
    const index = this.#index.get(id);
    if (index === undefined) return;
    this.release(id);
    if (this.anchor !== null) this.#blocked.set(index, id);
  }

  /** Frees the blocked slots whose former owner is gone or at least a pitch from the slot. */
  unblockFar(position: (id: string) => Pt | undefined): void {
    for (const [index, owner] of this.#blocked) {
      const p = position(owner);
      const slot = this.pointAt(index);
      if (p === undefined || slot === null || Math.hypot(p.x - slot.x, p.y - slot.y) >= SLOT_GAP) {
        this.#blocked.delete(index);
      }
    }
  }

  /**
   * Where a slime waking in slot `index` steps to: a pitch outside the pile's current radius, on
   * the ray from the anchor through its slot, with `rnd` jitter of 8 art px, kept in the field.
   * Call before the slime is released, so its own slot counts toward the radius.
   */
  leavePoint(index: number, rnd: () => number): Pt | null {
    const field = this.#field;
    const anchor = this.anchorPoint();
    const slot = this.pointAt(index);
    if (field === null || anchor === null || slot === null) return null;
    let radius = Math.hypot(slot.x - anchor.x, slot.y - anchor.y);
    for (const i of this.#owner.keys()) {
      const p = this.pointAt(i);
      if (p !== null) radius = Math.max(radius, Math.hypot(p.x - anchor.x, p.y - anchor.y));
    }
    let dx = slot.x - anchor.x;
    let dy = slot.y - anchor.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) {
      const a = rnd() * Math.PI * 2;
      dx = Math.cos(a);
      dy = Math.sin(a);
    } else {
      dx /= len;
      dy /= len;
    }
    const reach = radius + DORM_DX;
    return clampTo(field, {
      x: anchor.x + dx * reach + (rnd() * 2 - 1) * 8,
      y: anchor.y + dy * reach + (rnd() * 2 - 1) * 8,
    });
  }
}
