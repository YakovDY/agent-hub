import { type AtlasKind, type BakedAtlas, bakeAtlas } from "./art/bake.ts";
import { grass } from "./art/grass.ts";
import { frameAt } from "./model/anim.ts";
import { FrameLoop, type FrameLoopDeps, type LoopDocument } from "./model/frame-loop.ts";
import { computeLayout, type Layout } from "./model/layout.ts";
import { Motion } from "./model/motion.ts";
import { Orbit, type OrbitParams } from "./model/orbit.ts";
import { Scene, type SceneInput, type Slime, showsDot } from "./model/scene.ts";
import { type Selection, selectedId } from "./model/select.ts";
import type { SettingsStore } from "./model/settings.ts";
import { SUMMARY_INTERVAL_MS, type SummaryCounts, sameCounts, summarise } from "./model/summary.ts";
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
}

const FADE_MS = 300;
const SHAPE_DOME = 0;
/** Added to the z of the selected group so it stands above every other slime (AD-90). */
const RAISE = 1e6;
const DOT_BLINK_MS = 600;

export const atlasKey = (color: string, size: AtlasKind = "main", sel = false): AtlasKey =>
  `${SHAPE_DOME}|${color}|${size}${sel ? "|sel" : ""}`;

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
  readonly scene = new Scene();
  /** Bake time of every atlas so far, ms (the benchmark gates the maximum). */
  readonly bakeMs: number[] = [];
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
  #bakedTranslucency: number | null = null;
  #baking = false;
  #reducedMotion = false;
  #destroyed = false;

  constructor(deps: EngineDeps) {
    this.#deps = deps;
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
      step: (dt) => {
        const { moveSpeed } = this.#deps.settings.get();
        this.#motion.step(dt, this.#mains, this.#layout, moveSpeed);
        this.#orbit.step(dt, this.#subs, this.#orbitParams());
      },
      render: () => this.#render(),
      onFrame: this.#deps.onFrame,
      perf: this.#deps.perf,
    });
    this.#loop.start();
  }

  resize(size: CanvasSize): void {
    this.#size = size;
    this.#renderer?.resize(size);
    this.#relayout();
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
  }

  #refresh(settingsChanged = false): void {
    if (this.#renderer === null) return;
    const { holdMs, translucency } = this.#deps.settings.get();
    const changed = this.scene.apply(this.#deps.roster.getState(), this.#now(), holdMs);
    this.#lists();
    if (translucency !== this.#bakedTranslucency) {
      // A translucency change re-bakes every atlas; each new one replaces the old when it is
      // ready, so slimes keep showing the old look meanwhile (AD-85).
      this.#bakedTranslucency = translucency;
      for (const key of this.#ready) this.#queued.add(key);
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
    const { moveSpeed, subagentSpeedFactor, subagentRadius } = this.#deps.settings.get();
    return {
      parent: (id) => this.#motion.position(id),
      layout: this.#layout,
      moveSpeed,
      speedFactor: subagentSpeedFactor,
      radius: subagentRadius,
      size: this.#subSize(),
    };
  }

  /** Recomputes regions, scale and homes; only when roster or size changed. */
  #relayout(): void {
    if (this.#size === null) return;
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
    if (this.#layout.width !== previous.width || this.#layout.height !== previous.height) {
      const g = grass(this.#layout.width, this.#layout.height);
      this.#field = {
        version: ++this.#grassVersion,
        width: g.width,
        height: g.height,
        rgba: g.data,
      };
    }
    this.#motion.sync(this.#mains, this.#layout);
    this.#orbit.sync(this.#subs, this.#orbitParams());
  }

  /** The atlas key of the selected slime's `sel` look, or null when nothing is selected and shown. */
  #selectedKey(): AtlasKey | null {
    const id = selectedId(this.scene.selection);
    const slime = id === null ? undefined : this.scene.slimes.get(id);
    return slime === undefined ? null : atlasKey(slime.color, slime.kind, true);
  }

  /** Queues a bake for every colour in use and for the selected slime; drops atlases no slime uses. */
  #syncAtlases(): void {
    const renderer = this.#renderer;
    if (renderer === null) return;
    const used = new Set<AtlasKey>();
    for (const slime of this.scene.slimes.values()) used.add(atlasKey(slime.color, slime.kind));
    const selected = this.#selectedKey();
    if (selected !== null) used.add(selected);
    for (const key of used) {
      if (!this.#ready.has(key) && !this.#queued.has(key)) this.#queued.add(key);
    }
    this.#queued.forEach((key) => {
      if (!used.has(key)) this.#queued.delete(key);
    });
    for (const key of [...this.#ready]) {
      if (!used.has(key)) {
        renderer.dropAtlas(key);
        this.#ready.delete(key);
      }
    }
    this.#scheduleBake();
  }

  #scheduleBake(): void {
    if (this.#baking || this.#queued.size === 0 || this.#destroyed) return;
    this.#baking = true;
    (this.#deps.idle ?? defaultIdle)(() => {
      this.#baking = false;
      if (this.#destroyed || this.#renderer === null) return;
      const key = this.#queued.values().next().value as AtlasKey | undefined;
      if (key !== undefined) {
        this.#queued.delete(key);
        const [, color, size, sel] = key.split("|") as [string, string, AtlasKind, string?];
        const t0 = (this.#deps.perf ?? (() => performance.now()))();
        try {
          const atlas: BakedAtlas = bakeAtlas({
            shape: SHAPE_DOME,
            color,
            translucency: this.#deps.settings.get().translucency,
            size,
            sel: sel === "sel",
          });
          this.bakeMs.push((this.#deps.perf ?? (() => performance.now()))() - t0);
          this.#renderer.setAtlas(key, atlas);
          this.#ready.add(key);
        } catch (error) {
          // The slime stays undrawn; the next roster change retries.
          console.error("meadow: atlas bake failed", error);
        }
      }
      this.#scheduleBake();
    });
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
    for (const slime of this.scene.slimes.values()) {
      const sub = slime.kind === "sub";
      const plain = atlasKey(slime.color, slime.kind);
      const selected = slime.id === selId;
      const selKey = selected ? atlasKey(slime.color, slime.kind, true) : null;
      // Until the `sel` atlas is baked the slime is raised without its glow.
      const key = selKey !== null && this.#ready.has(selKey) ? selKey : plain;
      if (!this.#ready.has(key)) continue;
      const pos = sub ? this.#orbit.position(slime.id) : this.#motion.position(slime.id);
      if (pos === undefined) continue;
      const z = pos.y + (slime.sessionId === group ? RAISE : 0);
      const alpha = Math.min(1, (now - slime.bornAt) / FADE_MS);
      draws.push({
        id: slime.id,
        atlas: key,
        anim: slime.anim,
        frame: frameAt(slime.anim, slime.since, now, speed, sub),
        x: pos.x,
        y: pos.y,
        z,
        size: sub ? subSize : 1,
        hit: true,
        lift: 0,
        glow: key === selKey,
        shadow: null,
        alpha,
      });
      drawn++;
      // The dot is always drawn and blinks by alpha, so its sprite is not recreated each blink.
      if (showsDot(slime)) {
        draws.push({
          id: `d:${slime.sessionId}`,
          atlas: plain,
          anim: "dot",
          frame: 0,
          x: pos.x,
          y: pos.y,
          z: z + 0.5,
          size: 1,
          hit: false,
          lift: 0,
          glow: false,
          shadow: null,
          alpha: dotOn ? alpha : 0,
        });
      }
    }
    this.drawn = drawn;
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
