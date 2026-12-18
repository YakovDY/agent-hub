import { type AnimId, type AtlasKind, type BakedAtlas, bakeSteps } from "./art/bake.ts";
import type { GestureAnim } from "./art/gesture-frames.ts";
import { grass } from "./art/grass.ts";
import { isWaitRow, isWaitStatus } from "./art/wait-frames.ts";
import { WALK_FRAMES, type WalkAnim } from "./art/walk-frames.ts";
import { frameAt, isEnd, playMs, type ShownAnim } from "./model/anim.ts";
import { Carry, type Pt } from "./model/carry.ts";
import { FrameLoop, type FrameLoopDeps, type LoopDocument } from "./model/frame-loop.ts";
import { dizzyMs, Gesture, type GestureEvent, SHAKE_WINDOW_MS } from "./model/gesture.ts";
import { GroundPress } from "./model/ground-click.ts";
import { computeLayout, fieldOf, type Layout } from "./model/layout.ts";
import { gaitOf, Motion, type WalkView } from "./model/motion.ts";
import { Orbit, type OrbitParams } from "./model/orbit.ts";
import { FADE_MS, Scene, type SceneInput, type Slime, showsDot } from "./model/scene.ts";
import { type Selection, selectedId, slimeId } from "./model/select.ts";
import type { SettingsStore } from "./model/settings.ts";
import { SUMMARY_INTERVAL_MS, type SummaryCounts, sameCounts, summarise } from "./model/summary.ts";
import { pickVariant } from "./model/variant.ts";
import type {
  AtlasKey,
  CanvasSize,
  FieldDraw,
  MeadowRenderer,
  SlimeDraw,
} from "./render/renderer.ts";

/** What the meadow reads of the roster store (AD-82): state and change notifications only. */
export interface RosterSource {
  getState(): SceneInput;
  subscribe(listener: () => void): () => void;
}

export interface EngineDeps {
  roster: RosterSource;
  settings: SettingsStore;
  createRenderer: () => Promise<MeadowRenderer>;
  /** Wall clock in ms (animations, fade-in); injected for tests. */
  now?: () => number;
  raf?: FrameLoopDeps["raf"];
  caf?: FrameLoopDeps["caf"];
  doc?: LoopDocument;
  /** Runs `task` in idle time (one atlas bake each); defaults to `requestIdleCallback`. */
  idle?: (task: () => void) => void;
  /** Benchmark hook: JS time per frame and the gap between frames. */
  onFrame?: FrameLoopDeps["onFrame"];
  perf?: () => number;
  /** Called when the status counts for the canvas label change, at most every 5 s (AD-97). */
  onSummary?: (counts: SummaryCounts) => void;
  /** A click on a slime (a press released within 250 ms and 4 px): the page navigates (AD-90). */
  onClick?: (target: SlimeTarget) => void;
  /** A click on empty ground while a conversation is selected: the page goes to `/` (FB-56). */
  onGroundClick?: () => void;
  /** A lifted slime landed after a shake or a slam: the page asks the prompt model (AD-91). */
  onNudge?: (target: SlimeTarget) => void;
  /** Called once per drawn frame with the engine clock: the prompt queue's timers (AD-92). */
  onTick?: (now: number) => void;
  /** Span of the idle turns, ms (the benchmark and the showcase compress it; not a setting). */
  idleTurnMs?: readonly [number, number];
}

/** The conversation a slime stands for: a session, or one of its subagents. */
export interface SlimeTarget {
  sessionId: string;
  agentId: string | null;
}

/** A lifted slime: in the hand (`lifted`), or falling after a gentle release. */
interface Lift {
  id: string;
  carry: Carry;
  phase: "lifted" | "falling";
  anim: GestureAnim;
  since: number;
  /** Whether the landing sends a nudge (a shake and then a gentle release). */
  nudge: boolean;
  /** The lift variant (0-based) of this gesture: one for `lift-in`, `lift` and `land` (page 2). */
  variant: number;
  /** This slime's gesture count when it began: the seed of the dizzy time after a shake (FB-37). */
  gesture: number;
  /**
   * When the dizziness ends (ms): the end of the shake plus `dizzyMs`, moved on by every new
   * shake of the gesture; negative infinity before the first shake (FB-37). It shows in the air
   * (`lift-dizzy`) and, if the slime is let go before it ends, on the ground.
   */
  dizzyUntil: number;
  /** Whether the dizzy air row shows now, and since when. */
  dizzy: boolean;
  dizzySince: number;
}

/**
 * A slam, land or dizzy animation playing after a release. A `land` after a shake whose dizzy
 * timer has not ended carries `dizzyUntil`: when the land ends the slime goes on dizzy until then.
 */
interface Overlay {
  anim: GestureAnim;
  since: number;
  variant: number;
  dizzyUntil?: number;
  /** Whether the slime was already selected when the landing began (only a new selection cuts). */
  selected?: boolean;
}

/** Added to the z of the selected group so it stands above every other slime (AD-90). */
const RAISE = 1e6;
const DOT_BLINK_MS = 600;
/** Added to the z of a lifted slime so it hangs above every other one (AD-91). */
const LIFTED = 2e6;
/** Art px from a slime's ground point to the top of its body until its atlas is baked (a dome). */
const HEADROOM = 20;
/**
 * How long an atlas nobody keeps stays on the GPU before it is dropped (FB-46 S3): a colour a
 * slime returns to within this time (a session that ends and restarts, a brief roster change)
 * is drawn at once, not re-baked; longer than that its 2-3 MB per part is freed.
 */
export const ATLAS_EVICT_MS = 120_000;
/** How often the frame loop looks for atlases past `ATLAS_EVICT_MS` (ms). */
const EVICT_CHECK_MS = 5000;

/**
 * `shape|colour|size[|sel]`: one atlas per shape, colour, size and look (AD-85, AD-93). A key
 * with a `|x` suffix is its extra part (the other variants and `appear`), one with `|w` the wait
 * part (the waiting takes, FB-54 part 2), baked only for a slime that waits on background work.
 */
export const atlasKey = (
  shape: number,
  color: string,
  size: AtlasKind = "main",
  sel = false,
): AtlasKey => `${shape}|${color}|${size}${sel ? "|sel" : ""}`;

/** The walk row for what a walking slime does (a left and a right row of each take). */
const walkAnimOf = (w: WalkView): WalkAnim =>
  `${w.search ? "search" : "walk"}-${w.kind}-${w.right ? "r" : "l"}` as WalkAnim;

function defaultIdle(task: () => void): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => task());
  else setTimeout(task, 0);
}

/**
 * The meadow's engine: roster → scene → layout → draw list → renderer, one atlas bake per idle
 * slot, one frame loop. Slime targets rebuild only when the roster, the route, the settings or
 * the field size change; per frame it only advances animation frames, the walkers, the dots'
 * blink and the fade-in (AD-95).
 */
export class MeadowEngine {
  readonly scene: Scene;
  /** Bake time of every atlas so far, ms (the benchmark gates the maximum). */
  readonly bakeMs: number[] = [];
  /** Atlases baked so far by part, and the bytes of the ones held now (the benchmark reports them). */
  readonly bakeParts = { base: 0, extra: 0, wait: 0 };
  readonly #atlasBytes = new Map<AtlasKey, number>();
  /** RGBA megabytes of the atlases the renderer holds now. */
  get atlasMB(): number {
    let bytes = 0;
    for (const n of this.#atlasBytes.values()) bytes += n;
    return bytes / 1e6;
  }

  /** Decoded CPU-side megabytes the renderer still holds beside the GPU atlases (FB-46 S2: 0 once released). */
  get cpuMB(): number {
    return (this.#renderer?.cpuBytes?.() ?? 0) / 1e6;
  }

  /** Slimes (main and subagent, dots excluded) handed to the renderer in the last frame. */
  drawn = 0;
  readonly #deps: EngineDeps;
  readonly #now: () => number;
  #renderer: MeadowRenderer | null = null;
  #loop: FrameLoop | null = null;
  #unsubscribe: Array<() => void> = [];
  #size: CanvasSize | null = null;
  #layout: Layout = { scale: 1, width: 1, height: 1, regions: new Map() };
  #field: FieldDraw["grass"] | null = null;
  #grassVersion = 0;
  readonly #motion = new Motion();
  readonly #orbit = new Orbit();
  #mains: Slime[] = [];
  #subs: Slime[] = [];
  #summary: SummaryCounts | null = null;
  #summaryAt = Number.NEGATIVE_INFINITY;
  #draws: SlimeDraw[] = [];
  readonly #ready = new Set<AtlasKey>();
  readonly #queued = new Set<AtlasKey>();
  /** The atlas keys (with their `|x` parts) the last sync wanted; a running bake job outside it is dropped. */
  readonly #wanted = new Set<AtlasKey>();
  /** Each slime's last drawn (ready) plain atlas: kept drawn until its new one is ready. */
  readonly #shown = new Map<string, AtlasKey>();
  /** Art px from the ground point to the top of the body box, per baked atlas (bubble anchor). */
  readonly #headroom = new Map<AtlasKey, number>();
  /** When each held atlas was first seen unkept (ms, the engine's clock); it is dropped after `ATLAS_EVICT_MS`. */
  readonly #unkeptSince = new Map<AtlasKey, number>();
  /** Plain atlas keys a slime moved off to a new one (colour, shape, translucency): dropped without the grace. */
  readonly #superseded = new Set<AtlasKey>();
  #evictCheckedAt = Number.NEGATIVE_INFINITY;
  #bakedTranslucency: number | null = null;
  #baking = false;
  /** The wait atlas keys wanted at the last frame: a change resyncs the queue and drops parts nobody draws. */
  #waitSig = "";
  /** The atlas keys some slime needs the extra part of, as last seen (FB-46 S3). */
  #extraSig = "";
  /** The atlas being baked, a row at a time over several idle slots (AD-95). */
  #job: {
    key: AtlasKey;
    part: "base" | "extra" | "wait";
    translucency: number;
    steps: Generator<void, BakedAtlas, void>;
  } | null = null;
  #reducedMotion = false;
  #destroyed = false;
  #frozen = false;
  /** A size or settings change arrived while frozen: lay out once on thaw. */
  #pendingLayout = false;
  readonly #gesture = new Gesture();
  #pressId: string | null = null;
  readonly #ground = new GroundPress();
  #lift: Lift | null = null;
  /** Slam and land animations playing after a release, by slime id. */
  readonly #overlays = new Map<string, Overlay>();
  /** Lift gestures per slime so far: the seed of the next lift variant. */
  readonly #gestures = new Map<string, number>();
  #heldByPage: ReadonlySet<string> = new Set();

  constructor(deps: EngineDeps) {
    this.#deps = deps;
    this.scene = new Scene({ idleTurnMs: deps.idleTurnMs });
    // The scene places sleepers in the pile with the field, positions and hands it lends here.
    this.scene.attachDorm({
      field: (projectId) => this.#layout.regions.get(projectId) ?? null,
      position: (id) => this.#motion.position(id),
      held: (id) => this.#held().has(id),
      // The yawn is a row of the extra part (FB-58 S3); without it the slime walks at once.
      canYawn: (slime) => this.#ready.has(`${atlasKey(slime.shape, slime.color, slime.kind)}|x`),
    });
    this.#now = deps.now ?? (() => performance.now());
  }

  /** Creates and mounts the renderer, then starts following the roster. Throws if init fails. */
  async start(canvas: HTMLCanvasElement, size: CanvasSize): Promise<void> {
    const renderer = await this.#deps.createRenderer();
    if (this.#destroyed) {
      // Unmounted (or a StrictMode remount) while the chunk loaded: never touch the canvas.
      renderer.destroy();
      return;
    }
    // A resize while the chunk loaded wins over the size captured when the effect ran.
    const mounted = this.#size ?? size;
    try {
      await renderer.mount(canvas, mounted);
    } catch (error) {
      renderer.destroy();
      throw error;
    }
    if (this.#destroyed) {
      renderer.destroy();
      return;
    }
    this.#renderer = renderer;
    this.#size = this.#size ?? mounted;
    if (this.#size !== mounted) renderer.resize(this.#size);
    this.#bakedTranslucency = this.#deps.settings.get().translucency;
    // FB-46 S2: the renderer keeps no decoded copy, so a GPU loss means a re-bake from the spec.
    renderer.onAtlasesLost?.((keys) => this.#atlasesLost(keys));
    this.#unsubscribe = [
      this.#deps.roster.subscribe(() => this.#refresh()),
      // A settings change (e.g. `slimeScale`) lays the field out again.
      this.#deps.settings.subscribe(() => this.#refresh(true)),
    ];
    this.#refresh();
    this.#loop = new FrameLoop({
      raf: this.#deps.raf ?? ((cb) => requestAnimationFrame(cb)),
      caf: this.#deps.caf ?? ((h) => cancelAnimationFrame(h)),
      doc: this.#deps.doc ?? document,
      step: (dt) => this.#step(dt),
      render: () => this.#render(),
      onFrame: this.#deps.onFrame,
      perf: this.#deps.perf,
    });
    if (!this.#frozen) this.#loop.start();
  }

  resize(size: CanvasSize): void {
    this.#size = size;
    // Frozen (FB-47): remember the size; one resize and one relayout follow on thaw.
    if (this.#frozen) {
      this.#pendingLayout = true;
      return;
    }
    this.#renderer?.resize(size);
    this.#relayout();
  }

  /** True while the engine ignores size and settings relayouts and draws nothing (FB-47). */
  get frozen(): boolean {
    return this.#frozen;
  }

  /**
   * Freezes the meadow while the sidebar is resized (FB-47): the frame loop stops (the canvas keeps
   * its last frame), a gesture in progress is put down gently, and size changes and settings
   * relayouts are held back. Thawing applies the final size once (one renderer resize, one relayout)
   * and resumes the loop.
   */
  setFrozen(frozen: boolean): void {
    if (frozen === this.#frozen || this.#destroyed) return;
    this.#frozen = frozen;
    if (frozen) {
      this.cancelGesture();
      this.#loop?.stop();
      return;
    }
    if (this.#pendingLayout && this.#size !== null) {
      this.#pendingLayout = false;
      this.#renderer?.resize(this.#size);
      this.#relayout();
    }
    this.#loop?.start();
  }

  /** Draws one frame now (tests, the bench's canvas capture). */
  renderNow(): void {
    this.#render();
  }

  /** The slime id under a canvas point (CSS px), top-most first. */
  hit(x: number, y: number): string | null {
    return this.#renderer?.hit(x, y) ?? null;
  }

  /** The conversation a click at a canvas point opens, or null on empty ground (AD-90). */
  pick(x: number, y: number): { sessionId: string; agentId: string | null } | null {
    const id = this.hit(x, y);
    const slime = id === null ? undefined : this.scene.slimes.get(id);
    if (slime === undefined) return null;
    return {
      sessionId: slime.sessionId,
      agentId: slime.kind === "sub" ? (slime.agentId ?? null) : null,
    };
  }

  /** Whether a slime is in the hand (the page shows the grabbing cursor). */
  get lifting(): boolean {
    return this.#lift?.phase === "lifted";
  }

  /** A press at a canvas point (CSS px, `t` ms on the engine clock); true when it is on a slime. */
  pointerDown(x: number, y: number, t: number): boolean {
    // A press while a slime is still in the hand (its release was lost: a second pointer, a
    // pointerup outside the window) puts that slime down gently first, so nothing stays lifted.
    if (this.lifting) this.cancelGesture();
    const id = this.hit(x, y);
    this.#pressId = id;
    this.#gesture.down(x, y, t, id !== null);
    this.#ground.down(x, y, t, id !== null, id === null && this.#overDot(x, y));
    return id !== null;
  }

  /** Whether a canvas point is on an unseen-update dot (above a slime's head): not ground. */
  #overDot(x: number, y: number): boolean {
    const reach = 6 * this.#layout.scale;
    for (const slime of this.scene.slimes.values()) {
      if (!showsDot(slime)) continue;
      const head = this.screenPoint(slimeId(slime.sessionId));
      if (head !== null && Math.abs(x - head.x) <= reach && Math.abs(y - head.y) <= reach)
        return true;
    }
    return false;
  }

  pointerMove(x: number, y: number, t: number): void {
    this.#ground.move(x, y);
    this.#handle(this.#gesture.move(x, y, t), t);
    this.#point(x, y);
  }

  pointerUp(x: number, y: number, t: number): void {
    if (this.#ground.up(x, y, t, this.scene.selection)) this.#deps.onGroundClick?.();
    this.#point(x, y);
    this.#handle(this.#gesture.up(x, y, t), t);
  }

  /** `pointercancel`, Esc, blur or a hidden page: a lifted slime is put down gently, no nudge. */
  cancelGesture(): void {
    this.#ground.cancel();
    const now = this.#now();
    this.#handle(this.#gesture.cancel(), now);
    // The hand and the gesture can disagree (a lift refused or a press restarted the gesture):
    // a slime still in the hand is put down all the same, with no nudge.
    this.#endLift(false, false, now);
  }

  /** Slimes the page holds still while their bubble is open (story 3). */
  setHeld(ids: ReadonlySet<string>): void {
    this.#heldByPage = ids;
  }

  /** A slime's ground point, canvas CSS px; null when it is gone. */
  groundPoint(id: string): { x: number; y: number } | null {
    const pos = this.scene.slimes.has(id) ? this.#position(id) : undefined;
    if (pos === undefined) return null;
    return { x: pos.x * this.#layout.scale, y: pos.y * this.#layout.scale };
  }

  /** Where a bubble for a slime goes: above its head, canvas CSS px; null when it is gone. */
  screenPoint(id: string): { x: number; y: number } | null {
    const ground = this.groundPoint(id);
    if (ground === null) return null;
    const size = id.startsWith("a:") ? this.#subSize() : 1;
    const slime = this.scene.slimes.get(id);
    const shown = this.#shown.get(id);
    const key =
      slime === undefined ? undefined : (shown ?? atlasKey(slime.shape, slime.color, slime.kind));
    const head = (key === undefined ? undefined : this.#headroom.get(key)) ?? HEADROOM;
    return { x: ground.x, y: ground.y - head * size * this.#layout.scale };
  }

  /** The route's selection (AD-90): glow, raised group and the awake rule follow it. */
  select(selection: Selection): void {
    if (!this.scene.select(selection, this.#now())) return;
    this.#syncAtlases();
  }

  /** `prefers-reduced-motion: reduce` makes the unseen dot steady (FB-26). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#loop?.stop();
    for (const off of this.#unsubscribe) off();
    this.#unsubscribe = [];
    this.#renderer?.destroy();
    this.#renderer = null;
    // FB-46: release the bake bookkeeping too, so a destroyed engine holds no atlas state.
    this.#ready.clear();
    this.#queued.clear();
    this.#wanted.clear();
    this.#shown.clear();
    this.#headroom.clear();
    this.#atlasBytes.clear();
    this.#unkeptSince.clear();
    this.#superseded.clear();
    this.#job = null;
    this.#draws = [];
    this.#loop = null;
  }

  #point(x: number, y: number): void {
    const lift = this.#lift;
    if (lift?.phase !== "lifted") return;
    lift.carry.move(this.#art(x, y));
  }

  /** A canvas point (CSS px) in art px. */
  #art(x: number, y: number): Pt {
    return { x: x / this.#layout.scale, y: y / this.#layout.scale };
  }

  #position(id: string): { x: number; y: number } | undefined {
    return (id.startsWith("a:") ? this.#orbit : this.#motion).position(id);
  }

  #target(id: string): SlimeTarget | null {
    const slime = this.scene.slimes.get(id);
    if (slime === undefined) return null;
    return {
      sessionId: slime.sessionId,
      agentId: slime.kind === "sub" ? (slime.agentId ?? null) : null,
    };
  }

  #handle(events: readonly GestureEvent[], now: number): void {
    for (const event of events) {
      if (event.kind === "click") {
        const target = this.pick(event.x, event.y);
        if (target !== null) this.#deps.onClick?.(target);
      } else if (event.kind === "lift") {
        this.#beginLift(event.px, event.py, now);
      } else if (event.kind === "release") {
        this.#endLift(event.slam, event.nudge, now, event.shakeAt);
      } else this.#endLift(false, false, now);
    }
  }

  /** The press turned into a lift: the slime hangs in the hand where it stood (height 0). */
  #beginLift(px: number, py: number, now: number): void {
    const id = this.#pressId;
    const pos = id === null ? undefined : this.#position(id);
    if (id === null || pos === undefined || this.#lift !== null) {
      this.#gesture.cancel();
      return;
    }
    // A hand takes a sleeper out of the pile; it stays where it is set down (FB-58).
    this.scene.lifted(id, now);
    const carry = new Carry();
    carry.start({ x: pos.x, y: pos.y }, this.#art(px, py));
    // A new gesture on a slime cuts a dizzy tail (or a landing) short.
    this.#overlays.delete(id);
    const gesture = this.#gestures.get(id) ?? 0;
    this.#lift = {
      id,
      carry,
      phase: "lifted",
      anim: "lift-in",
      since: now,
      nudge: false,
      variant: this.#liftVariant(id),
      gesture,
      dizzyUntil: Number.NEGATIVE_INFINITY,
      dizzy: false,
      dizzySince: now,
    };
  }

  /**
   * The lift variant of a new gesture (page 2: three), drawn from the slime's seeded generator;
   * the first variant until the other two are baked (the extra atlas), so one gesture never
   * changes art midway.
   */
  #liftVariant(id: string): number {
    const n = this.#gestures.get(id) ?? 0;
    this.#gestures.set(id, n + 1);
    const slime = this.scene.slimes.get(id);
    if (slime === undefined) return 0;
    if (!this.#ready.has(`${atlasKey(slime.shape, slime.color, slime.kind)}|x`)) return 0;
    return pickVariant(id, "lift", n, 3);
  }

  /** Let go: a slam plays `slam` at the shadow point at once; anything else falls and lands. */
  #endLift(slam: boolean, nudge: boolean, now: number, shakeAt: number | null = null): void {
    const lift = this.#lift;
    if (lift === null || lift.phase !== "lifted") return;
    if (slam) {
      this.#lift = null;
      this.#overlays.set(lift.id, { anim: "slam", since: now, variant: 0 });
      this.#drop(lift);
      this.#nudged(lift.id);
      return;
    }
    if (shakeAt !== null) this.#restartDizzy(lift, shakeAt);
    lift.phase = "falling";
    lift.anim = "lift";
    lift.nudge = nudge;
    lift.carry.release();
  }

  /** The dizzy timer runs from `SHAKE_WINDOW_MS` after the last shake reversal (FB-37). */
  #restartDizzy(lift: Lift, shakeAt: number): void {
    lift.dizzyUntil = shakeAt + SHAKE_WINDOW_MS + dizzyMs(lift.id, lift.gesture);
  }

  /** Puts the slime's walker at the shadow point: it stays there and carries on from it. */
  #drop(lift: Lift): void {
    const { x, y } = lift.carry.ground;
    if (lift.id.startsWith("a:")) this.#orbit.place(lift.id, x, y);
    else this.#motion.place(lift.id, x, y);
  }

  #nudged(id: string): void {
    const target = this.#target(id);
    if (target !== null) this.#deps.onNudge?.(target);
  }

  /** Where a carried ground point may be: the project's region, or the parent's radius. */
  #clampFor(slime: Slime): (p: Pt) => Pt {
    const { width, height } = this.#layout;
    const field = (p: Pt): Pt => ({
      x: Math.min(Math.max(p.x, 0), width),
      y: Math.min(Math.max(p.y, 0), height),
    });
    if (slime.kind === "sub") {
      const parent = this.#motion.position(slimeId(slime.sessionId));
      const radius = this.#deps.settings.get().subagentRadius;
      if (parent === undefined) return field;
      return (p) => {
        const dx = p.x - parent.x;
        const dy = p.y - parent.y;
        const d = Math.hypot(dx, dy);
        const q =
          d > radius ? { x: parent.x + (dx / d) * radius, y: parent.y + (dy / d) * radius } : p;
        return field(q);
      };
    }
    const r = this.#layout.regions.get(slime.projectId);
    if (r === undefined) return field;
    return (p) =>
      field({
        x: Math.min(Math.max(p.x, r.x), r.x + r.w),
        y: Math.min(Math.max(p.y, r.y), r.y + r.h),
      });
  }

  /** The slimes a hand, a landing animation or a bubble holds still. */
  #held(): ReadonlySet<string> {
    if (this.#lift === null && this.#overlays.size === 0) return this.#heldByPage;
    const ids = new Set(this.#heldByPage);
    if (this.#lift !== null) ids.add(this.#lift.id);
    for (const id of this.#overlays.keys()) ids.add(id);
    return ids;
  }

  /** One fixed model step: gesture timers, the carry, then the walkers. */
  #step(dt: number): void {
    const now = this.#now();
    const { moveSpeed, liftHeight, animSpeed } = this.#deps.settings.get();
    this.#handle(this.#gesture.tick(now), now);
    const selId = selectedId(this.scene.selection);
    for (const [id, o] of this.#overlays) {
      const slime = this.scene.slimes.get(id);
      if (slime === undefined) {
        this.#overlays.delete(id);
        continue;
      }
      // The dizzy tail is presentation only: an urgent state (`call`, an end) or the slime
      // becoming selected cuts it short.
      const cut =
        slime.anim === "call" || isEnd(slime.anim) || (slime.id === selId && o.selected !== true);
      if (o.anim === "dizzy") {
        if (cut || now >= (o.dizzyUntil ?? 0)) this.#overlays.delete(id);
      } else if (now - o.since >= playMs(o.anim, animSpeed, slime.kind === "sub", o.variant)) {
        if (o.dizzyUntil !== undefined && now < o.dizzyUntil && !cut) {
          this.#overlays.set(id, {
            anim: "dizzy",
            since: now,
            variant: 0,
            dizzyUntil: o.dizzyUntil,
            selected: o.selected,
          });
        } else this.#overlays.delete(id);
      }
    }
    const lift = this.#lift;
    if (lift !== null) {
      const slime = this.scene.slimes.get(lift.id);
      if (slime === undefined) {
        // It left the roster: no nudge, nothing to put down.
        this.#lift = null;
        this.#gesture.cancel();
      } else this.#stepLift(lift, slime, dt, now, liftHeight, animSpeed);
    }
    const held = this.#held();
    this.#motion.hold(held);
    this.#orbit.hold(held);
    const { gatherSpeedFactor, gatherMaxWalk } = this.#deps.settings.get();
    this.#motion.step(dt, this.#mains, this.#layout, moveSpeed, {
      dorm: this.scene.dorm,
      factor: gatherSpeedFactor,
      maxWalk: gatherMaxWalk,
      reduced: this.#reducedMotion,
      now,
    });
    if (this.scene.dorm.blockedCount > 0) {
      this.scene.dorm.unblockFar((id) => this.#motion.position(id));
    }
    this.#orbit.step(dt, this.#subs, this.#orbitParams());
  }

  #stepLift(
    lift: Lift,
    slime: Slime,
    dt: number,
    now: number,
    liftHeight: number,
    animSpeed: number,
  ): void {
    const set = (anim: GestureAnim) => {
      lift.anim = anim;
      lift.since = now;
    };
    // The dizziness starts with the shake and runs until its timer ends, held or falling.
    if (lift.phase === "lifted") {
      const at = this.#gesture.lastShakeAt;
      if (at !== null) this.#restartDizzy(lift, at);
    }
    const dizzy = now < lift.dizzyUntil;
    if (dizzy && !lift.dizzy) lift.dizzySince = now;
    lift.dizzy = dizzy;
    if (lift.phase === "lifted") {
      lift.carry.step(dt, liftHeight, this.#clampFor(slime));
      this.#drop(lift);
      if (this.#gesture.shaking(now)) {
        if (lift.anim !== "shake") set("shake");
      } else if (lift.anim === "shake") set("lift");
      else if (
        lift.anim === "lift-in" &&
        now - lift.since >= playMs("lift-in", animSpeed, slime.kind === "sub", lift.variant)
      ) {
        set("lift");
      }
      return;
    }
    if (!lift.carry.fall(dt)) return;
    this.#lift = null;
    // A shake whose dizzy timer has not ended leaves the slime dizzy on the ground until it does;
    // otherwise (a gentle drop, a slam, the timer over) it is a plain landing. The nudge (the
    // status ask) goes out at the landing, whatever the dizzy tail does.
    this.#overlays.set(lift.id, {
      anim: "land",
      since: now,
      variant: lift.variant,
      dizzyUntil: lift.dizzyUntil > now ? lift.dizzyUntil : undefined,
      selected: lift.id === selectedId(this.scene.selection),
    });
    if (lift.nudge) this.#nudged(lift.id);
  }

  #refresh(settingsChanged = false): void {
    if (this.#renderer === null) return;
    const { holdMs, translucency } = this.#deps.settings.get();
    const changed = this.scene.apply(this.#deps.roster.getState(), this.#now(), holdMs, {
      speed: this.#deps.settings.get().animSpeed,
      // The arrival needs the extra atlas; the slime waits for it, then fades in (FB-86).
      canAppear: (slime) => this.#ready.has(`${atlasKey(slime.shape, slime.color, slime.kind)}|x`),
      // A waiting take's entry part needs the wait part; without it the loop shows at once.
      canWait: (slime) => {
        const wanted = atlasKey(slime.shape, slime.color, slime.kind);
        const shown = this.#ready.has(wanted) ? wanted : (this.#shown.get(slime.id) ?? wanted);
        return this.#ready.has(`${shown}|w`);
      },
      // The bulb's exit part (`think-out`) lives in the extra part, with `think.2` (FB-92).
      canExit: (slime) => {
        const wanted = atlasKey(slime.shape, slime.color, slime.kind);
        const shown = this.#ready.has(wanted) ? wanted : (this.#shown.get(slime.id) ?? wanted);
        return this.#ready.has(`${shown}|x`);
      },
    });
    this.#lists();
    if (translucency !== this.#bakedTranslucency) {
      // A translucency change re-bakes every atlas; each new one replaces the old when it is
      // ready, so slimes keep showing the old look meanwhile (AD-85).
      this.#bakedTranslucency = translucency;
      // An unused atlas in its grace would come back stale: drop those at once, re-bake the rest.
      for (const key of this.#ready) {
        this.#queued.add(key);
        this.#superseded.add(key.replace(/\|[xw]$/, ""));
      }
    }
    if (changed || settingsChanged) this.#relayout();
    else this.#orbit.sync(this.#subs, this.#orbitParams());
    this.#syncAtlases();
  }

  /** The main and subagent slime lists, rebuilt when the slime set changes. */
  #lists(): void {
    this.#mains = [];
    this.#subs = [];
    for (const slime of this.scene.slimes.values()) {
      (slime.kind === "sub" ? this.#subs : this.#mains).push(slime);
    }
  }

  /** Subagent draw size relative to the field scale: `min(subagentScale, s) / s`. */
  #subSize(): number {
    const s = this.#layout.scale;
    return Math.min(this.#deps.settings.get().subagentScale, s) / s;
  }

  #orbitParams(): OrbitParams {
    const { moveSpeed, subagentSpeedFactor, subagentRadius, animSpeed } = this.#deps.settings.get();
    return {
      parent: (id) => this.#motion.position(id),
      layout: this.#layout,
      moveSpeed,
      speedFactor: subagentSpeedFactor,
      radius: subagentRadius,
      size: this.#subSize(),
      animSpeed,
    };
  }

  /** Recomputes regions, scale and homes; only when roster or size changed. */
  #relayout(): void {
    if (this.#size === null) return;
    if (this.#frozen) {
      this.#pendingLayout = true;
      return;
    }
    const state = this.#deps.roster.getState();
    // The coverage rule and the regions count main slimes only (AD-88): subagents are small and
    // short-lived, and counting them would rescale the field on every subagent start.
    const counts = new Map<string, number>();
    for (const slime of this.#mains) {
      counts.set(slime.projectId, (counts.get(slime.projectId) ?? 0) + 1);
    }
    const names = new Map(state.projects.map((p) => [p.projectId, p.name]));
    const projects = [...counts].map(([projectId, count]) => ({
      projectId,
      name: names.get(projectId) ?? projectId,
      count,
    }));
    const previous = this.#layout;
    this.#layout = computeLayout(
      projects,
      this.#size.w,
      this.#size.h,
      this.#deps.settings.get().slimeScale,
    );
    if (this.#lift !== null && this.#layout.scale !== previous.scale) {
      // The field was rescaled under the hand: leave the slime where it is (its walker is
      // rescaled with the rest) and drop the gesture.
      this.#lift = null;
      this.#gesture.cancel();
    }
    if (this.#layout.width !== previous.width || this.#layout.height !== previous.height) {
      const g = grass(this.#layout.width, this.#layout.height);
      this.#field = {
        version: ++this.#grassVersion,
        width: g.width,
        height: g.height,
        rgba: g.data,
      };
    }
    const field = fieldOf(this.#layout);
    if (field !== null) this.scene.dorm.relayout(field);
    this.#motion.sync(this.#mains, this.#layout, this.scene.dorm);
    this.#orbit.sync(this.#subs, this.#orbitParams());
  }

  /** The atlas key of the selected slime's `sel` look, or null when nothing is selected and shown. */
  #selectedKey(): AtlasKey | null {
    const id = selectedId(this.scene.selection);
    const slime = id === null ? undefined : this.scene.slimes.get(id);
    return slime === undefined ? null : atlasKey(slime.shape, slime.color, slime.kind, true);
  }

  /** Whether a main slime's roster status maps to a wait animation or it still shows one. */
  #needsWait(slime: Slime): boolean {
    return slime.kind === "main" && (isWaitStatus(slime.mapped) || isWaitStatus(slime.anim));
  }

  /**
   * The atlas keys (plain, and `sel` for the selected slime) whose wait part some main slime
   * needs: its roster status maps to a wait animation or it still shows one (FB-54 part 2).
   */
  #waitKeys(): Set<AtlasKey> {
    const keys = new Set<AtlasKey>();
    const selected = selectedId(this.scene.selection);
    for (const slime of this.scene.slimes.values()) {
      if (!this.#needsWait(slime)) continue;
      keys.add(atlasKey(slime.shape, slime.color, slime.kind));
      if (slime.id === selected) keys.add(atlasKey(slime.shape, slime.color, slime.kind, true));
    }
    return keys;
  }

  /**
   * The atlas keys whose extra part (the other variants, `appear`, the yawn, the lift variants) a
   * slime needs now (FB-46 S3): one on a variant past the first, in the dormitory, or in the hand.
   * A colour that only ever idles on variant 1 never bakes its extra part.
   */
  #extraKeys(): Set<AtlasKey> {
    const keys = new Set<AtlasKey>();
    const selected = selectedId(this.scene.selection);
    for (const slime of this.scene.slimes.values()) {
      const needs =
        slime.variant > 0 ||
        slime.anim === "appear" ||
        slime.dorm !== undefined ||
        this.#lift?.id === slime.id ||
        this.#overlays.has(slime.id);
      if (!needs) continue;
      keys.add(atlasKey(slime.shape, slime.color, slime.kind));
      if (slime.id === selected) keys.add(atlasKey(slime.shape, slime.color, slime.kind, true));
    }
    return keys;
  }

  /** Queues a bake for every colour in use and for the selected slime; drops atlases no slime uses. */
  #syncAtlases(): void {
    const renderer = this.#renderer;
    if (renderer === null) return;
    const used = new Set<AtlasKey>();
    for (const slime of this.scene.slimes.values()) {
      used.add(atlasKey(slime.shape, slime.color, slime.kind));
    }
    const selected = this.#selectedKey();
    if (selected !== null) used.add(selected);
    const needWait = this.#waitKeys();
    const needExtra = this.#extraKeys();
    for (const key of [...used]) {
      if (!this.#ready.has(key) && !this.#queued.has(key)) this.#queued.add(key);
      // The extra atlas follows its base once that is ready (the other variants and `appear`).
      const extra = `${key}|x`;
      if (
        needExtra.has(key) &&
        this.#ready.has(key) &&
        !this.#ready.has(extra) &&
        !this.#queued.has(extra)
      ) {
        this.#queued.add(extra);
      }
      if (this.#ready.has(key) || this.#queued.has(extra)) used.add(extra);
      // The wait part is baked only for an atlas a waiting slime draws from, after its base.
      const wait = `${key}|w`;
      if (needWait.has(key)) {
        if (this.#ready.has(key) && !this.#ready.has(wait) && !this.#queued.has(wait)) {
          this.#queued.add(wait);
        }
        if (this.#ready.has(wait) || this.#queued.has(wait)) used.add(wait);
      }
    }
    this.#queued.forEach((key) => {
      if (!used.has(key)) this.#queued.delete(key);
    });
    this.#wanted.clear();
    for (const key of used) {
      this.#wanted.add(key);
      this.#wanted.add(`${key}|x`);
      if (needWait.has(key)) this.#wanted.add(`${key}|w`);
    }
    this.#promote();
    this.#scheduleBake();
  }

  /**
   * Each slime shows its wanted atlas as soon as it is ready; until then it keeps the one it
   * showed (a changed colour, shape or translucency never blinks a slime out). Atlases no slime
   * wants or still shows are dropped.
   */
  #promote(): void {
    const renderer = this.#renderer;
    if (renderer === null) return;
    const keep = new Set<AtlasKey>();
    const selected = this.#selectedKey();
    if (selected !== null) keep.add(selected);
    for (const [id, slime] of this.scene.slimes) {
      const wanted = atlasKey(slime.shape, slime.color, slime.kind);
      if (this.#ready.has(wanted)) {
        const before = this.#shown.get(id);
        // The atlas this slime moved off (a changed colour or shape) is replaced, not unused: no grace.
        if (before !== undefined && before !== wanted) {
          this.#superseded.add(before);
          this.#superseded.add(`${before}|sel`);
        }
        this.#shown.set(id, wanted);
      }
      const shown = this.#shown.get(id);
      keep.add(wanted);
      keep.add(`${wanted}|x`);
      if (shown !== undefined) {
        keep.add(shown);
        keep.add(`${shown}|x`);
      }
      // A waiting slime keeps the wait part of the atlas it still shows, so it never blinks to idle.
      if (this.#needsWait(slime)) {
        keep.add(`${wanted}|w`);
        if (shown !== undefined) keep.add(`${shown}|w`);
      }
    }
    if (selected !== null) keep.add(`${selected}|x`);
    for (const key of this.#waitKeys()) keep.add(`${key}|w`);
    for (const id of [...this.#shown.keys()]) {
      if (!this.scene.slimes.has(id)) this.#shown.delete(id);
    }
    // FB-46 S3: an atlas nobody keeps stays through ATLAS_EVICT_MS, so a colour that comes back is
    // not re-baked; only then its GPU copy is dropped.
    const now = this.#now();
    for (const key of [...this.#ready]) {
      const plain = key.replace(/\|[xw]$/, "");
      if (keep.has(key)) {
        this.#unkeptSince.delete(key);
        this.#superseded.delete(plain);
        continue;
      }
      const since = this.#unkeptSince.get(key) ?? now;
      this.#unkeptSince.set(key, since);
      if (now - since < ATLAS_EVICT_MS && !this.#superseded.has(plain)) continue;
      renderer.dropAtlas(key);
      this.#atlasBytes.delete(key);
      this.#ready.delete(key);
      this.#headroom.delete(key);
      this.#unkeptSince.delete(key);
    }
    // A superseded mark outlives the drop (its extra and wait parts follow the base); it goes with the last part.
    for (const key of [...this.#superseded]) {
      if (![...this.#ready].some((k) => k === key || k.startsWith(`${key}|`))) {
        this.#superseded.delete(key);
      }
    }
  }

  /** The renderer lost (and dropped) these atlases: forget them and bake the ones still wanted again. */
  #atlasesLost(keys: readonly AtlasKey[]): void {
    for (const key of keys) {
      this.#unkeptSince.delete(key);
      this.#atlasBytes.delete(key);
      this.#ready.delete(key);
      this.#headroom.delete(key);
    }
    this.#syncAtlases();
  }

  /** One idle slot's share of a bake, ms: a slot stops after the row that passes it (AD-95: 30 ms). */
  static readonly SLICE_MS = 12;

  #scheduleBake(): void {
    if (this.#baking || (this.#queued.size === 0 && this.#job === null) || this.#destroyed) return;
    this.#baking = true;
    (this.#deps.idle ?? defaultIdle)(() => {
      this.#baking = false;
      if (this.#destroyed || this.#renderer === null) return;
      this.#bakeSlot(this.#renderer);
      this.#scheduleBake();
    });
  }

  /** One idle slot: starts the next atlas (bases first, so first paint never waits for an extra) or continues one. */
  #bakeSlot(renderer: MeadowRenderer): void {
    const perf = this.#deps.perf ?? (() => performance.now());
    if (this.#job !== null && !this.#wanted.has(this.#job.key)) {
      // Nothing wants this atlas any more: drop the job at the slot, not at its end.
      this.#job.steps.return(undefined as never);
      this.#job = null;
    }
    if (this.#job === null) {
      // Bases first, then extras, then wait parts: first paint never waits for the others.
      const queued = [...this.#queued];
      const key = (queued.find((k) => !k.endsWith("|x") && !k.endsWith("|w")) ??
        queued.find((k) => k.endsWith("|x")) ??
        queued[0]) as AtlasKey | undefined;
      if (key === undefined) return;
      this.#queued.delete(key);
      const [shapeText, color, size, ...flags] = key.split("|") as [
        string,
        string,
        AtlasKind,
        ...string[],
      ];
      const part = flags.includes("x") ? "extra" : flags.includes("w") ? "wait" : "base";
      const { translucency } = this.#deps.settings.get();
      this.#job = {
        key,
        part,
        translucency,
        steps: bakeSteps({
          shape: Number(shapeText),
          color,
          translucency,
          size,
          sel: flags.includes("sel"),
          part,
        }),
      };
    }
    const job = this.#job;
    const t0 = perf();
    try {
      let step = job.steps.next();
      while (!step.done && perf() - t0 < MeadowEngine.SLICE_MS) step = job.steps.next();
      this.bakeMs.push(perf() - t0);
      if (!step.done) return;
      this.#job = null;
      const atlas = step.value;
      renderer.setAtlas(job.key, atlas);
      this.#atlasBytes.set(job.key, atlas.rgba.length);
      this.bakeParts[job.part]++;
      this.#ready.add(job.key);
      if (job.translucency !== this.#deps.settings.get().translucency) this.#queued.add(job.key);
      if (job.part === "base") this.#headroom.set(job.key, atlas.cell.ay - atlas.body.y);
      this.#promote();
      if (job.part === "base") this.#syncAtlases();
    } catch (error) {
      // The slime stays undrawn; the next roster change retries.
      this.#job = null;
      console.error("meadow: atlas bake failed", error);
    }
  }

  #render(): void {
    const renderer = this.#renderer;
    const field = this.#field;
    if (renderer === null || field === null) return;
    const now = this.#now();
    const { animSpeed: speed, holdMs } = this.#deps.settings.get();
    const before = this.scene.slimes.size;
    if (this.scene.tick(now, holdMs, speed)) {
      // An `end` finished: the slime left, so the regions change.
      this.#lists();
      this.#relayout();
      this.#syncAtlases();
    } else if (this.scene.slimes.size !== before) this.#lists();
    this.#publishSummary(now);
    const draws = this.#draws;
    draws.length = 0;
    const subSize = this.#subSize();
    const selId = selectedId(this.scene.selection);
    // The selected slime's whole group (its main slime and that main's subagents) is raised.
    const group =
      selId !== null && this.scene.slimes.has(selId) ? this.scene.selection?.sessionId : null;
    const dotOn = this.#reducedMotion || Math.floor(now / DOT_BLINK_MS) % 2 === 0;
    let drawn = 0;
    const lift = this.#lift;
    for (const slime of this.scene.slimes.values()) {
      const sub = slime.kind === "sub";
      // The atlas its project's shape and colour want, or the one it showed until that is baked.
      const wanted = atlasKey(slime.shape, slime.color, slime.kind);
      const plain = this.#ready.has(wanted) ? wanted : (this.#shown.get(slime.id) ?? wanted);
      const selected = slime.id === selId;
      const selKey = selected ? atlasKey(slime.shape, slime.color, slime.kind, true) : null;
      // Until the `sel` atlas is baked the slime is raised without its glow.
      const key = selKey !== null && this.#ready.has(selKey) ? selKey : plain;
      if (!this.#ready.has(key)) continue;
      // A new slime waits, undrawn, for the art of its arrival (the extra atlas is queued for it).
      if (slime.arrivalDeadline !== undefined) continue;
      const pos = sub ? this.#orbit.position(slime.id) : this.#motion.position(slime.id);
      if (pos === undefined) continue;
      const lifted = lift !== null && lift.id === slime.id;
      const over = lifted ? lift : this.#overlays.get(slime.id);
      const z = pos.y + (slime.sessionId === group ? RAISE : 0) + (lifted ? LIFTED : 0);
      // The arrival fades itself in its art; the fade-in is for every other first sight.
      // A slime born after another (the rest of a pile on a first snapshot) waits at zero first.
      const fadeIn = Math.max(0, Math.min(1, (now - slime.bornAt) / FADE_MS));
      const alpha =
        (slime.anim === "appear" ? 1 : fadeIn) * (sub ? 1 : this.#motion.alpha(slime.id));
      // A moving idle or search slime shows a walk cycle by its phase; a held one never does.
      const walk =
        sub || over !== undefined || gaitOf(slime.anim, slime.dorm) === "still"
          ? null
          : this.#motion.walk(slime.id);
      // A held slime whose dizzy timer runs shows the dizzy lift row (the shake row has its own stars).
      const airDizzy = lifted && lift.dizzy && lift.anim !== "shake";
      const shown = airDizzy ? "lift-dizzy" : over?.anim;
      // A waiting take draws the part its sequence is on (FB-54 part 2); until the wait part of
      // its atlas is baked the slime stands idle, never blinks out.
      let part = over === undefined && walk === null ? slime.wait?.play : undefined;
      // The bulb draws its own row until its exit (`think-out`) plays (FB-92).
      if (slime.wait?.take === "bulb" && slime.wait.phase !== "exit") part = undefined;
      // The selected atlas without its wait part yet draws the wait frame from the plain one.
      let atlasOf = key;
      // A waiting take's parts live in the wait part of the atlas, the bulb's exit in the extra part.
      const partSuffix = part !== undefined && isWaitRow(part.anim) ? "|w" : "|x";
      if (part !== undefined && !this.#ready.has(`${key}${partSuffix}`)) {
        if (key !== plain && this.#ready.has(`${plain}${partSuffix}`)) atlasOf = plain;
        else part = undefined;
      }
      // Only a waiting take stands idle without its part; the bulb falls back to its own loop row.
      const idleFor =
        slime.wait !== undefined &&
        isWaitStatus(slime.anim) &&
        part === undefined &&
        over === undefined;
      // A gatherer yawns in place before its walk (FB-58 S3), holding the last frame until it
      // moves; the selected atlas without its extra part draws the yawn from the plain one.
      const dorm = slime.dorm;
      let yawn = dorm?.phase === "gather" ? dorm.yawn : undefined;
      if (yawn !== undefined && (sub || over !== undefined || walk !== null)) yawn = undefined;
      if (yawn !== undefined && !this.#ready.has(`${atlasOf}|x`)) {
        if (atlasOf !== plain && this.#ready.has(`${plain}|x`)) atlasOf = plain;
        else yawn = undefined;
      }
      const anim: AnimId =
        walk === null
          ? yawn !== undefined
            ? "yawn"
            : (shown ?? part?.anim ?? (idleFor ? "idle" : slime.anim))
          : walkAnimOf(walk);
      // 0-based variant of the row: the gesture's lift variant, the status animation's, or the walk's only one.
      const variant =
        walk !== null
          ? 0
          : over !== undefined
            ? over.variant
            : idleFor
              ? 0
              : (part?.variant ?? slime.variant);
      draws.push({
        id: slime.id,
        atlas: atlasOf,
        anim,
        variant: variant + 1,
        frame:
          walk === null
            ? frameAt(
                anim as ShownAnim,
                airDizzy
                  ? lift.dizzySince
                  : yawn !== undefined
                    ? (dorm?.since ?? now)
                    : (over?.since ?? part?.since ?? slime.frameSince),
                now,
                speed,
                sub,
                variant,
              )
            : Math.min(WALK_FRAMES - 1, Math.floor(walk.phase * WALK_FRAMES)),
        x: pos.x,
        y: pos.y,
        z,
        size: sub ? subSize : 1,
        hit: true,
        lift: lifted ? lift.carry.height : 0,
        glow: key === selKey && atlasOf === key,
        alpha,
      });
      drawn++;
      if (lifted || over?.anim === "land") {
        // The light shadow marks the height by the FB-14 rule; it is no part of the hand's art.
        // The `land` rows are baked without one (held rows), so it stays through the whole landing
        // at the same ground point (FB-55).
        draws.push({
          id: `h:${slime.id}`,
          atlas: plain,
          anim: "shadow",
          variant: 1,
          frame: 0,
          x: pos.x,
          y: pos.y,
          z: pos.y - 0.5,
          size: sub ? subSize : 1,
          hit: false,
          lift: 0,
          glow: false,
          alpha,
        });
      }
      if (dotOn && !lifted && showsDot(slime)) {
        draws.push({
          id: `d:${slime.sessionId}`,
          atlas: plain,
          anim: "dot",
          variant: 1,
          frame: 0,
          x: pos.x,
          y: pos.y,
          z: z + 0.5,
          size: 1,
          hit: false,
          lift: 0,
          glow: false,
          alpha,
        });
      }
    }
    this.drawn = drawn;
    const sig = [...this.#waitKeys()].sort().join(",");
    const extraSig = [...this.#extraKeys()].sort().join(",");
    if (sig !== this.#waitSig || extraSig !== this.#extraSig) {
      this.#waitSig = sig;
      this.#extraSig = extraSig;
      this.#syncAtlases();
    } else if (this.#unkeptSince.size > 0 && now - this.#evictCheckedAt >= EVICT_CHECK_MS) {
      this.#evictCheckedAt = now;
      this.#promote();
    }
    this.#deps.onTick?.(now);
    renderer.draw(draws, { scale: this.#layout.scale, grass: field });
  }

  /** Hands the status counts to the canvas label when they changed, at most every 5 s. */
  #publishSummary(now: number): void {
    if (this.#deps.onSummary === undefined || now - this.#summaryAt < SUMMARY_INTERVAL_MS) return;
    this.#summaryAt = now;
    const counts = summarise(
      this.#mains.map((slime) => slime.anim),
      this.#subs.map((slime) => slime.anim),
    );
    if (this.#summary !== null && sameCounts(this.#summary, counts)) return;
    this.#summary = counts;
    this.#deps.onSummary(counts);
  }
}
