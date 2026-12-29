import { drawDot } from "./dot.ts";
import { ANIM_ORDER, type MainAnim } from "./frames.ts";
import { GESTURE_ORDER, GESTURE_VARIANTS, type GestureAnim } from "./gesture-frames.ts";
import { type BodyStamp, CELL, createKit, MAIN_R, shadow } from "./kit.ts";
import { PixelBuffer } from "./pixels.ts";
import { selSparks } from "./sel.ts";
import { bodyMask, sprite } from "./sprite.ts";
import { SUB_ORDER, type SubAnim } from "./sub-frames.ts";
import { type SUB_VARIANTS, specOf, type ThinkPart, variantCount } from "./variants.ts";
import { isWaitRow, WAIT_PART_ORDER, type WaitPart } from "./wait-frames.ts";
import { isWalkAnim, WALK_ORDER, WALK_STAND_IN, type WalkAnim } from "./walk-frames.ts";

/** `main` = the agent's slime (R 9); `sub` = a subagent's (R 5, its own stand-ins). */
export type AtlasKind = "main" | "sub";
/** Every animation id an atlas can hold; `dot` is the FB-26 marker row of the plain main atlas. */
export type AnimId =
  | MainAnim
  | SubAnim
  | GestureAnim
  | WalkAnim
  | WaitPart
  | ThinkPart
  | "dot"
  | "appear"
  | "oops"
  | "yawn";

/** The key of one row of an atlas: the animation id and its variant number (from 1). */
export const rowId = (id: AnimId, variant: number): string => `${id}.${variant}`;

const isGesture = (id: AnimId): id is GestureAnim => Object.hasOwn(GESTURE_VARIANTS, id);

/**
 * Which rows an atlas holds: `base` (variant 1 of every animation, the gestures, the walk rows,
 * `oops` and the dot: what first paint needs), `extra` (the other variants, `appear`, the yawn and `think-out`), `wait`
 * (the waiting takes and their parts, FB-54 part 2: about as many frames as the other two
 * together, so it is baked only for an atlas whose slime waits on background work), or `all`.
 * The parts have the same cell and anchor (AD-85, technical decision 2).
 */
export type AtlasPart = "base" | "extra" | "wait" | "all";

export const SUB_R = 5;

export interface AtlasSpec {
  shape: number;
  color: string;
  /** Body translucency, percent. */
  translucency: number;
  size?: AtlasKind;
  /** Selected look: glow baked behind every slime call, plus the spark line (FB-14 "Selected" 2). */
  sel?: boolean;
  /** Which rows to bake; default all. */
  part?: AtlasPart;
}

export interface BakedAnim {
  count: number;
  fps: number;
  /** Top-left of each frame cell in the atlas, art px. */
  cells: ReadonlyArray<readonly [number, number]>;
  /** FB-133: the bodies of each frame, in its cell: what a pointer can touch. */
  bodies: ReadonlyArray<readonly BodyStamp[]>;
}

/** One atlas per shape × colour × size × look: a row per animation, frames left to right, 1 art px = 1 texel. */
export interface BakedAtlas {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  cell: { w: number; h: number; ax: number; ay: number };
  /** The resting slime's body box inside a cell, plus 1 px each side (the bubbles' anchor). */
  body: { x: number; y: number; w: number; h: number };
  /** The resting slime's body itself, for a frame that draws no slime. */
  rest: BodyStamp;
  /** Rows by `<anim>.<variant>`. */
  anims: Partial<Record<string, BakedAnim>>;
}

const COLUMNS = 8;

interface Plan {
  id: AnimId;
  /** Variant number, from 1. */
  v: number;
  count: number;
  fps: number;
}

const plans = (id: AnimId, sub: boolean): Plan[] => {
  const n = variantCount(id, sub);
  const out: Plan[] = [];
  for (let v = 1; v <= n; v++) {
    const spec = specOf(id, sub, v - 1) as { count: number; fps: number };
    out.push({ id, v, count: spec.count, fps: spec.fps });
  }
  return out;
};

/** The part of an atlas a row lives in. */
export const partOfRow = (id: AnimId, v: number): Exclude<AtlasPart, "all"> =>
  isWaitRow(id)
    ? "wait"
    : id === "appear" || id === "yawn" || id === "think-out" || v > 1
      ? "extra"
      : "base";

/** Whether a row lives in the extra part of an atlas. */
export const isExtraRow = (id: AnimId, v: number): boolean => partOfRow(id, v) === "extra";

/**
 * The rows of an atlas in order: the status rows (and `appear`, `oops`, the waiting parts), then the gesture rows
 * (the shadow row only in the plain atlases: the shadow draw never uses a selected one), then
 * the walk rows of the main atlases (FB-30 part 2), then the dot row in the plain main atlas.
 * A row with more than 8 frames continues on the next atlas row.
 */
export function rowsOf(spec: AtlasSpec): Plan[] {
  const sub = spec.size === "sub";
  const gestures: Plan[] = GESTURE_ORDER.filter((id) => !(spec.sel && id === "shadow")).flatMap(
    (id) => plans(id, sub),
  );
  let rows: Plan[];
  if (sub) {
    rows = [...SUB_ORDER.flatMap((id) => plans(id, true)), ...gestures];
  } else {
    rows = [
      ...ANIM_ORDER.flatMap((id) => plans(id, false)),
      ...plans("appear", false),
      ...plans("oops", false),
      ...plans("yawn", false),
      ...plans("think-out", false),
      ...WAIT_PART_ORDER.flatMap((id) => plans(id, false)),
      ...gestures,
      ...WALK_ORDER.map((id) => ({
        id,
        v: 1,
        count: WALK_STAND_IN[id].count,
        fps: WALK_STAND_IN[id].fps,
      })),
    ];
    if (!spec.sel) rows.push({ id: "dot", v: 1, count: 1, fps: 1 });
  }
  const part = spec.part ?? "all";
  return part === "all" ? rows : rows.filter((r) => partOfRow(r.id, r.v) === part);
}

/**
 * One frame of one animation variant in its own cell (the golden test hashes these); `bodies`
 * takes the slime's body in it.
 */
export function bakeFrame(
  id: AnimId,
  i: number,
  spec: AtlasSpec,
  v = 1,
  bodies?: BodyStamp[],
): PixelBuffer {
  const frame = new PixelBuffer(CELL.w, CELL.h);
  if (id === "dot") {
    drawDot(frame, spec.shape, spec.color, MAIN_R);
    return frame;
  }
  const sub = spec.size === "sub";
  if (isGesture(id)) {
    const R = sub ? SUB_R : MAIN_R;
    if (id === "shadow") {
      shadow(frame, CELL.cx, CELL.gy, R);
      return frame;
    }
    const def = specOf(id, sub, v - 1) as (typeof GESTURE_VARIANTS)[GestureAnim][number];
    const kit = createKit(frame, spec.shape, spec.color, spec.translucency, R, {
      sr: SUB_R,
      bodies,
      glow: spec.sel ? [1, 3] : undefined,
      force: def.force,
    });
    def.draw(kit, i);
    if (spec.sel) selSparks(createKit(frame, spec.shape, spec.color, spec.translucency, R), i);
    return frame;
  }
  const walkDef = isWalkAnim(id) ? WALK_STAND_IN[id] : null;
  const def = walkDef ?? specOf(id, sub, v - 1);
  if (def === undefined) throw new Error(`bake: no ${id} variant ${v}`);
  const subDef = sub ? (def as (typeof SUB_VARIANTS)[SubAnim][number]) : null;
  const R = subDef?.R ?? MAIN_R;
  const anchor = subDef?.anchor ?? { dx: 0, dy: 0 };
  const kit = createKit(frame, spec.shape, spec.color, spec.translucency, R, {
    sr: SUB_R,
    bodies,
    cx: CELL.cx + anchor.dx,
    gy: CELL.gy + anchor.dy,
    glow: spec.sel ? [1, 3] : undefined,
  });
  def.draw(kit, i);
  if (spec.sel) {
    const sparks = createKit(
      frame,
      spec.shape,
      spec.color,
      spec.translucency,
      sub ? SUB_R : MAIN_R,
    );
    selSparks(sparks, i);
  }
  return frame;
}

/** Bakes an atlas to the end (tests, the golden script, the gallery). */
export function bakeAtlas(spec: AtlasSpec): BakedAtlas {
  const steps = bakeSteps(spec);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * Bakes an atlas one row at a time (a long row one atlas line at a time): a step yields after each (a few milliseconds), so the
 * engine can spread one atlas over several idle slots and no slot passes the bake budget (AD-95).
 */
export function* bakeSteps(spec: AtlasSpec): Generator<void, BakedAtlas, void> {
  const rows = rowsOf(spec);
  const lines = rows.reduce((n, r) => n + Math.ceil(r.count / COLUMNS), 0);
  const atlas = new PixelBuffer(COLUMNS * CELL.w, Math.max(1, lines) * CELL.h);
  const anims: Partial<Record<string, BakedAnim>> = {};
  let line = 0;
  for (const { id, v, count, fps } of rows) {
    const cells: Array<readonly [number, number]> = [];
    const bodies: BodyStamp[][] = [];
    for (let i = 0; i < count; i++) {
      const x = (i % COLUMNS) * CELL.w;
      const y = (line + Math.floor(i / COLUMNS)) * CELL.h;
      const stamps: BodyStamp[] = [];
      atlas.drawImage(bakeFrame(id, i, spec, v, stamps), x, y);
      bodies.push(stamps);
      cells.push([x, y]);
      // A long row yields after each atlas line too, so a slot never holds a whole 40-frame row.
      if ((i + 1) % COLUMNS === 0 && i + 1 < count) yield;
    }
    line += Math.ceil(count / COLUMNS);
    anims[rowId(id, v)] = { count, fps, cells, bodies };
    yield;
  }
  // The body box: the rest sprite placed as `kit.slime` places it at the cell point.
  const s = sprite(
    spec.shape,
    spec.size === "sub" ? SUB_R : MAIN_R,
    {},
    spec.color,
    spec.translucency,
  );
  const body = {
    x: Math.round(CELL.cx - s.width / 2) - 1,
    y: CELL.gy - s.height + 2 - 1,
    w: s.width + 2,
    h: s.height + 2,
  };
  const rest = { x: body.x + 1, y: body.y + 1, w: s.width, h: s.height, mask: bodyMask(s) };
  return {
    width: atlas.width,
    height: atlas.height,
    rgba: atlas.data,
    cell: { w: CELL.w, h: CELL.h, ax: CELL.cx, ay: CELL.gy },
    body,
    rest,
    anims,
  };
}
