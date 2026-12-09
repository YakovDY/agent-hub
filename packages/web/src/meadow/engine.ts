import { type BakedAtlas, bakeAtlas } from "./art/bake.ts";
import { grass } from "./art/grass.ts";
import { frameAt } from "./model/anim.ts";
import { FrameLoop, type FrameLoopDeps, type LoopDocument } from "./model/frame-loop.ts";
import { computeLayout, type Layout } from "./model/layout.ts";
import { Motion } from "./model/motion.ts";
import { Scene, type SceneInput } from "./model/scene.ts";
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

export const atlasKey = (color: string): AtlasKey => `${SHAPE_DOME}|${color}|main`;

function defaultIdle(task: () => void): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => task());
  else setTimeout(task, 0);
}

/**
 * The meadow's engine: roster → scene → layout → draw list → renderer, one atlas bake per idle
 * slot, one frame loop. Slime targets rebuild only when the roster, the settings or the field
 * size change; per frame it only advances animation frames and the fade-in (AD-95).
 */
export class MeadowEngine {
  readonly scene = new Scene();
  /** Bake time of every atlas so far, ms (the benchmark gates the maximum). */
  readonly bakeMs: number[] = [];
  /** Slimes handed to the renderer in the last frame. */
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
  #summary: SummaryCounts | null = null;
  #summaryAt = Number.NEGATIVE_INFINITY;
  #draws: SlimeDraw[] = [];
  readonly #ready = new Set<AtlasKey>();
  readonly #queued = new Set<AtlasKey>();
  #bakedTranslucency: number | null = null;
  #baking = false;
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
        const slimes = this.scene.slimes.values();
        this.#motion.step(dt, slimes, this.#layout, this.#deps.settings.get().moveSpeed);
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

  hit(x: number, y: number): string | null {
    return this.#renderer?.hit(x, y) ?? null;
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
    if (translucency !== this.#bakedTranslucency) {
      // A translucency change re-bakes every atlas; each new one replaces the old when it is
      // ready, so slimes keep showing the old look meanwhile (AD-85).
      this.#bakedTranslucency = translucency;
      for (const key of this.#ready) this.#queued.add(key);
    }
    if (changed || settingsChanged) this.#relayout();
    this.#syncAtlases();
  }

  /** Recomputes regions, scale and homes; only when roster or size changed. */
  #relayout(): void {
    if (this.#size === null) return;
    const state = this.#deps.roster.getState();
    const counts = new Map<string, number>();
    for (const slime of this.scene.slimes.values()) {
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
    this.#motion.sync(this.scene.slimes.values(), this.#layout);
  }

  /** Queues a bake for every colour in use and drops atlases no slime uses. */
  #syncAtlases(): void {
    const renderer = this.#renderer;
    if (renderer === null) return;
    const used = new Set<AtlasKey>();
    for (const slime of this.scene.slimes.values()) used.add(atlasKey(slime.color));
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
        const color = key.split("|")[1] as string;
        const t0 = (this.#deps.perf ?? (() => performance.now()))();
        try {
          const atlas: BakedAtlas = bakeAtlas({
            shape: SHAPE_DOME,
            color,
            translucency: this.#deps.settings.get().translucency,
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
    if (this.scene.tick(now, holdMs, speed)) {
      // An `end` finished: the slime left, so the regions change.
      this.#relayout();
      this.#syncAtlases();
    }
    this.#publishSummary(now);
    const draws = this.#draws;
    draws.length = 0;
    for (const slime of this.scene.slimes.values()) {
      const key = atlasKey(slime.color);
      if (!this.#ready.has(key)) continue;
      const pos = this.#motion.position(slime.id);
      if (pos === undefined) continue;
      const frame = frameAt(slime.anim, slime.since, now, speed);
      draws.push({
        id: slime.id,
        atlas: key,
        anim: slime.anim,
        frame,
        x: pos.x,
        y: pos.y,
        z: pos.y,
        lift: 0,
        glow: false,
        shadow: null,
        alpha: Math.min(1, (now - slime.bornAt) / FADE_MS),
      });
    }
    this.drawn = draws.length;
    renderer.draw(draws, { scale: this.#layout.scale, grass: field });
  }

  /** Hands the status counts to the canvas label when they changed, at most every 5 s. */
  #publishSummary(now: number): void {
    if (this.#deps.onSummary === undefined || now - this.#summaryAt < SUMMARY_INTERVAL_MS) return;
    this.#summaryAt = now;
    const counts = summarise([...this.scene.slimes.values()].map((slime) => slime.anim));
    if (this.#summary !== null && sameCounts(this.#summary, counts)) return;
    this.#summary = counts;
    this.#deps.onSummary(counts);
  }
}
