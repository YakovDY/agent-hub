import { drawDot } from "./dot.ts";
import { ANIM_ORDER, type MainAnim, STAND_IN } from "./frames.ts";
import { GESTURE_ORDER, GESTURE_STAND_IN, type GestureAnim } from "./gesture-frames.ts";
import { CELL, createKit, MAIN_R, shadow } from "./kit.ts";
import { PixelBuffer } from "./pixels.ts";
import { selSparks } from "./sel.ts";
import { sprite } from "./sprite.ts";
import { SUB_ORDER, SUB_STAND_IN, type SubAnim } from "./sub-frames.ts";
import { isWalkAnim, WALK_ORDER, WALK_STAND_IN, type WalkAnim } from "./walk-frames.ts";

/** `main` = the agent's slime (R 9); `sub` = a subagent's (R 5, its own stand-ins). */
export type AtlasKind = "main" | "sub";
/** Every animation id an atlas can hold; `dot` is the FB-26 marker row of the plain main atlas. */
export type AnimId = MainAnim | SubAnim | GestureAnim | WalkAnim | "dot";

const isGesture = (id: AnimId): id is GestureAnim => Object.hasOwn(GESTURE_STAND_IN, id);

export const SUB_R = 5;

export interface AtlasSpec {
  shape: number;
  color: string;
  /** Body translucency, percent. */
  translucency: number;
  size?: AtlasKind;
  /** Selected look: glow baked behind every slime call, plus the spark line (FB-14 "Selected" 2). */
  sel?: boolean;
}

export interface BakedAnim {
  count: number;
  fps: number;
  /** Top-left of each frame cell in the atlas, art px. */
  cells: ReadonlyArray<readonly [number, number]>;
}

/** One atlas per shape × colour × size × look: a row per animation, frames left to right, 1 art px = 1 texel. */
export interface BakedAtlas {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  cell: { w: number; h: number; ax: number; ay: number };
  /** The resting slime's body box inside a cell, plus 1 px each side: the hit box (S1b review). */
  body: { x: number; y: number; w: number; h: number };
  anims: Partial<Record<AnimId, BakedAnim>>;
}

const COLUMNS = 8;

interface Plan {
  id: AnimId;
  count: number;
  fps: number;
}

/**
 * The rows of an atlas in order: the status rows, then the six gesture rows (the shadow row only
 * in the plain atlases: the shadow draw never uses a selected one), then the six walk rows of the
 * main atlases (FB-30 part 2), then the dot row in the plain main atlas.
 */
function rowsOf(spec: AtlasSpec): Plan[] {
  const gestures: Plan[] = GESTURE_ORDER.filter((id) => !(spec.sel && id === "shadow")).map(
    (id) => ({ id, ...pick(GESTURE_STAND_IN[id]) }),
  );
  if (spec.size === "sub") {
    return [...SUB_ORDER.map((id) => ({ id, ...pick(SUB_STAND_IN[id]) })), ...gestures];
  }
  const rows: Plan[] = [
    ...ANIM_ORDER.map((id) => ({ id, ...pick(STAND_IN[id]) })),
    ...gestures,
    ...WALK_ORDER.map((id) => ({ id, ...pick(WALK_STAND_IN[id]) })),
  ];
  if (!spec.sel) rows.push({ id: "dot", count: 1, fps: 1 });
  return rows;
}
const pick = ({ count, fps }: { count: number; fps: number }) => ({ count, fps });

/** One frame of one animation in its own cell (the golden test hashes these). */
export function bakeFrame(id: AnimId, i: number, spec: AtlasSpec): PixelBuffer {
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
    const kit = createKit(frame, spec.shape, spec.color, spec.translucency, R, {
      sr: SUB_R,
      glow: spec.sel ? [1, 3] : undefined,
      force: GESTURE_STAND_IN[id].force,
    });
    GESTURE_STAND_IN[id].draw(kit, i);
    if (spec.sel) selSparks(createKit(frame, spec.shape, spec.color, spec.translucency, R), i);
    return frame;
  }
  const walkDef = isWalkAnim(id) ? WALK_STAND_IN[id] : null;
  const subDef = sub ? SUB_STAND_IN[id as SubAnim] : null;
  const def = walkDef ?? subDef ?? STAND_IN[id as MainAnim];
  const R = subDef?.R ?? MAIN_R;
  const anchor = subDef?.anchor ?? { dx: 0, dy: 0 };
  const kit = createKit(frame, spec.shape, spec.color, spec.translucency, R, {
    sr: SUB_R,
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

export function bakeAtlas(spec: AtlasSpec): BakedAtlas {
  const rows = rowsOf(spec);
  const atlas = new PixelBuffer(COLUMNS * CELL.w, rows.length * CELL.h);
  const anims: Partial<Record<AnimId, BakedAnim>> = {};
  rows.forEach(({ id, count, fps }, row) => {
    const cells: Array<readonly [number, number]> = [];
    for (let i = 0; i < count; i++) {
      const x = i * CELL.w;
      const y = row * CELL.h;
      atlas.drawImage(bakeFrame(id, i, spec), x, y);
      cells.push([x, y]);
    }
    anims[id] = { count, fps, cells };
  });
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
  return {
    width: atlas.width,
    height: atlas.height,
    rgba: atlas.data,
    cell: { w: CELL.w, h: CELL.h, ax: CELL.cx, ay: CELL.gy },
    body,
    anims,
  };
}
