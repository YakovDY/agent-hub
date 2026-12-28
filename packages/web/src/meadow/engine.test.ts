import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import type { BakedAtlas } from "./art/bake.ts";
import {
  ATLAS_EVICT_MS,
  atlasKey,
  type EngineDeps,
  MeadowEngine,
  type RosterSource,
} from "./engine.ts";
import { DIZZY_MAX_MS, DIZZY_MIN_MS, dizzyMs, SHAKE_WINDOW_MS } from "./model/gesture.ts";
import type { SubStatus } from "./model/scene.ts";
import { createSettingsStore } from "./model/settings.ts";
import type { SummaryCounts } from "./model/summary.ts";
import type { FieldDraw, MeadowRenderer, SlimeDraw } from "./render/renderer.ts";

class FakeRenderer implements MeadowRenderer {
  atlases = new Map<string, BakedAtlas>();
  dropped: string[] = [];
  draws: SlimeDraw[][] = [];
  fields: FieldDraw[] = [];
  mounted = false;
  destroyed = false;
  async mount() {
    this.mounted = true;
  }
  setAtlas(key: string, atlas: BakedAtlas) {
    this.atlases.set(key, atlas);
    this.trackCpu(key, atlas);
  }
  dropAtlas(key: string) {
    this.dropped.push(key);
    this.atlases.delete(key);
    this.cpu.delete(key);
  }
  draw(frame: readonly SlimeDraw[], field: FieldDraw) {
    this.draws.push([...frame]);
    this.fields.push(field);
  }
  hitId: string | null = null;
  hit() {
    return this.hitId;
  }
  resizes: unknown[] = [];
  resize(size: unknown) {
    this.resizes.push(size);
  }
  destroy() {
    this.destroyed = true;
  }
  /** FB-46 S2: the decoded CPU copy a renderer holds until it releases it (a bake's rgba length). */
  releaseCpu = true;
  private cpu = new Map<string, number>();
  cpuBytes() {
    return [...this.cpu.values()].reduce((a, b) => a + b, 0);
  }
  lost: ((keys: string[]) => void) | null = null;
  onAtlasesLost(cb: (keys: string[]) => void) {
    this.lost = cb;
  }
  /** Simulates a GPU context restore: the renderer drops its atlases and tells the engine. */
  loseAll() {
    const keys = [...this.atlases.keys()];
    for (const k of keys) this.dropAtlas(k);
    this.lost?.(keys);
  }
  trackCpu(key: string, atlas: BakedAtlas) {
    if (this.releaseCpu) this.cpu.delete(key);
    else this.cpu.set(key, atlas.rgba.length);
  }
}

function setup(
  initial: { projects: Project[]; sessions: Session[]; subagents?: SubStatus[]; phase?: string },
  onSummary?: (c: SummaryCounts) => void,
  hooks: Pick<EngineDeps, "onClick" | "onGroundClick" | "onNudge" | "idleTurnMs" | "perf"> = {},
) {
  let state = initial;
  const listeners = new Set<() => void>();
  const roster: RosterSource = {
    getState: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const renderer = new FakeRenderer();
  const idle: Array<() => void> = [];
  let frameCb: ((t: number) => void) | null = null;
  let clock = 0;
  const settings = createSettingsStore();
  const engine = new MeadowEngine({
    roster,
    settings,
    createRenderer: async () => renderer,
    now: () => clock,
    raf: (cb) => {
      frameCb = cb;
      return 1;
    },
    caf: () => {},
    doc: { hidden: false, addEventListener() {}, removeEventListener() {} },
    idle: (task) => idle.push(task),
    // A frozen bake clock: one idle slot bakes a whole atlas (the slicing is the bench's concern).
    perf: () => 0,
    onSummary,
    ...hooks,
  });
  const set = (next: typeof state) => {
    state = next;
    for (const l of [...listeners]) l();
  };
  const frame = (t: number) => {
    clock = t;
    frameCb?.(t);
  };
  const runIdle = () => idle.shift()?.();
  return {
    engine,
    renderer,
    set,
    frame,
    runIdle,
    settings,
    pendingIdle: () => idle.length,
    now: () => clock,
  };
}

const project = (id: string, color: string, shape?: string): Project =>
  ({ projectId: id, name: id, color, active: true, shape }) as unknown as Project;
const session = (id: string, projectId: string): Session =>
  ({ sessionId: id, projectId, state: "idle" }) as unknown as Session;

const size = { w: 800, h: 600, dpr: 1 };

describe("MeadowEngine", () => {
  it("draws a slime only once its atlas is baked, one bake per idle slot", async () => {
    const h = setup({
      projects: [project("a", "#E5484D"), project("b", "#46A758")],
      sessions: [session("s1", "a"), session("s2", "b")],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    expect(h.renderer.mounted).toBe(true);
    h.frame(16);
    expect(h.renderer.draws.at(-1)).toEqual([]);
    h.runIdle();
    expect(h.renderer.atlases.size).toBe(1);
    h.frame(32);
    expect(h.renderer.draws.at(-1)).toHaveLength(1);
    h.runIdle();
    h.frame(48);
    const drawn = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(drawn.map((d) => d.id).sort()).toEqual(["s:s1", "s:s2"]);
    expect(drawn.every((d) => d.anim === "idle" && !d.glow && d.lift === 0)).toBe(true);
    expect(h.engine.bakeMs).toHaveLength(2);
    expect(h.engine.drawn).toBe(2);
  });

  it("fades a new slime in over 300 ms and animates idle frames at 5 fps", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(0);
    h.frame(150);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.alpha).toBeCloseTo(0.5);
    h.frame(1000);
    const d = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(d.alpha).toBe(1);
    expect(d.frame).toBe(5);
    expect(d.z).toBe(d.y);
  });

  it("follows roster changes: removal, new colour, unused atlas dropped, no per-frame rebuild", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(1);
    const first = h.renderer.draws.at(-1) as SlimeDraw[];
    h.frame(2);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.x).toBe(first[0]?.x);
    h.set({ projects: [project("a", "#0090FF")], sessions: [session("s1", "a")] });
    // The old colour's atlas stays drawn until the new one is baked, then it is dropped.
    expect(h.renderer.dropped).not.toContain(atlasKey(0, "#E5484D"));
    h.frame(2.5);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.atlas).toBe(atlasKey(0, "#E5484D"));
    h.runIdle();
    expect(h.renderer.dropped).toContain(atlasKey(0, "#E5484D"));
    h.frame(3);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.atlas).toBe(atlasKey(0, "#0090FF"));
    h.set({ projects: [project("a", "#0090FF")], sessions: [] });
    // A removal from a live roster plays `end` before the slime leaves (FB-30).
    h.frame(4);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.anim).toBe("end");
    h.frame(4 + 2000);
    expect(h.renderer.draws.at(-1)).toEqual([]);
  });

  it("a resync removes a slime at once, without end", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(1);
    expect(h.renderer.draws.at(-1)).toHaveLength(1);
    h.set({ projects: [project("a", "#E5484D")], sessions: [], phase: "resyncing" });
    h.set({ projects: [project("a", "#E5484D")], sessions: [], phase: "live" });
    h.frame(2);
    expect(h.renderer.draws.at(-1)).toEqual([]);
  });

  it("re-bakes every atlas when translucency changes", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    const before = h.renderer.atlases.get(atlasKey(0, "#E5484D"));
    h.settings.set({ translucency: 40 });
    // The old atlas stays until the new one is baked, then it is swapped in.
    expect(h.renderer.atlases.get(atlasKey(0, "#E5484D"))).toBe(before);
    h.runIdle();
    expect(h.renderer.atlases.get(atlasKey(0, "#E5484D"))?.rgba).not.toEqual(before?.rgba);
  });

  it("draws each slime and its subagents in the project's shape (AD-93)", async () => {
    const sub = {
      sessionId: "s1",
      agentId: "g1",
      projectId: "a",
      state: "working",
    } as unknown as SubStatus;
    const h = setup({
      projects: [project("a", "#E5484D", "drop"), project("b", "#46A758", "eared")],
      sessions: [session("s1", "a"), session("s2", "b"), session("s3", "c")],
      subagents: [sub],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    for (let i = 0; i < 6; i++) h.runIdle();
    h.frame(1000);
    const drawn = new Map((h.renderer.draws.at(-1) as SlimeDraw[]).map((d) => [d.id, d.atlas]));
    expect(drawn.get("s:s1")).toBe(atlasKey(1, "#E5484D"));
    expect(drawn.get("a:s1:g1")).toBe(atlasKey(1, "#E5484D", "sub"));
    expect(drawn.get("s:s2")).toBe(atlasKey(3, "#46A758"));
    // A session of an unknown project draws as a dome in the fallback grey.
    expect(drawn.get("s:s3")).toBe(atlasKey(0, "#8B8D98"));
  });

  it("an unknown or missing shape draws as a dome", async () => {
    const h = setup({
      projects: [project("a", "#E5484D", "blob"), project("b", "#46A758")],
      sessions: [session("s1", "a"), session("s2", "b")],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    for (let i = 0; i < 4; i++) h.runIdle();
    h.frame(1000);
    const atlases = (h.renderer.draws.at(-1) as SlimeDraw[]).map((d) => d.atlas).sort();
    expect(atlases).toEqual([atlasKey(0, "#46A758"), atlasKey(0, "#E5484D")].sort());
  });

  it("a shape change re-bakes that project's atlases without a slime disappearing", async () => {
    const sub = {
      sessionId: "s1",
      agentId: "g1",
      projectId: "a",
      state: "working",
    } as unknown as SubStatus;
    const h = setup({
      projects: [project("a", "#E5484D")],
      sessions: [session("s1", "a")],
      subagents: [sub],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    for (let i = 0; i < 4; i++) h.runIdle();
    h.frame(1000);
    expect(h.renderer.draws.at(-1)).toHaveLength(2);
    h.set({
      projects: [project("a", "#E5484D", "cube")],
      sessions: [session("s1", "a")],
      subagents: [sub],
    });
    // The new atlases are not baked yet: both slimes still draw, with the old ones.
    h.frame(1016);
    let now = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(now.map((d) => d.atlas).sort()).toEqual(
      [atlasKey(0, "#E5484D"), atlasKey(0, "#E5484D", "sub")].sort(),
    );
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      h.runIdle();
      h.frame(1032 + i * 16);
      seen.push((h.renderer.draws.at(-1) as SlimeDraw[]).length);
    }
    expect(seen.every((n) => n === 2)).toBe(true);
    now = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(now.map((d) => d.atlas).sort()).toEqual(
      [atlasKey(2, "#E5484D"), atlasKey(2, "#E5484D", "sub")].sort(),
    );
    expect(h.renderer.dropped).toContain(atlasKey(0, "#E5484D"));
    expect(h.renderer.dropped).toContain(atlasKey(0, "#E5484D", "sub"));
    expect(h.renderer.atlases.has(atlasKey(0, "#E5484D"))).toBe(false);
  });

  it("anchors a bubble over each shape's own head: a drop is taller than a dome", async () => {
    const h = setup({
      projects: [project("a", "#E5484D", "dome"), project("b", "#46A758", "drop")],
      sessions: [session("s1", "a"), session("s2", "b")],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    for (let i = 0; i < 4; i++) h.runIdle();
    const head = (id: string) => {
      const ground = h.engine.groundPoint(id) as { y: number };
      return ground.y - (h.engine.screenPoint(id) as { y: number }).y;
    };
    expect(head("s:s2")).toBeGreaterThan(head("s:s1"));
  });

  it("lays the field out again when a setting such as slimeScale changes", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(1);
    expect(h.renderer.fields.at(-1)?.scale).toBe(3);
    h.settings.set({ slimeScale: 1 });
    h.frame(2);
    expect(h.renderer.fields.at(-1)?.scale).toBe(1);
  });

  describe("frozen while the sidebar is resized (FB-47)", () => {
    it("draws nothing and ignores size changes, then lays out once on thaw", async () => {
      const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
      await h.engine.start({} as HTMLCanvasElement, size);
      h.runIdle();
      h.frame(1);
      const drawn = h.renderer.draws.length;
      const version = h.renderer.fields.at(-1)?.grass.version ?? 0;
      expect(h.renderer.resizes).toHaveLength(0);
      h.engine.setFrozen(true);
      h.engine.resize({ w: 700, h: 600, dpr: 1 });
      h.engine.resize({ w: 650, h: 600, dpr: 1 });
      h.frame(17);
      h.frame(33);
      expect(h.renderer.resizes).toHaveLength(0);
      expect(h.renderer.draws).toHaveLength(drawn);
      h.engine.setFrozen(false);
      expect(h.renderer.resizes).toEqual([{ w: 650, h: 600, dpr: 1 }]);
      h.frame(50);
      expect(h.renderer.draws.length).toBeGreaterThan(drawn);
      // One grass regeneration for the whole freeze, not one per size.
      expect(h.renderer.fields.at(-1)?.grass.version).toBe(version + 1);
    });

    it("does not resize on thaw when nothing changed", async () => {
      const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
      await h.engine.start({} as HTMLCanvasElement, size);
      h.engine.setFrozen(true);
      h.engine.setFrozen(false);
      expect(h.renderer.resizes).toHaveLength(0);
    });

    it("holds back a settings relayout until thaw", async () => {
      const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
      await h.engine.start({} as HTMLCanvasElement, size);
      h.runIdle();
      h.frame(1);
      h.engine.setFrozen(true);
      h.settings.set({ sidebarWidth: 500, slimeScale: 1 });
      h.frame(2);
      expect(h.renderer.fields.at(-1)?.scale).toBe(3);
      h.engine.setFrozen(false);
      h.frame(3);
      expect(h.renderer.fields.at(-1)?.scale).toBe(1);
    });

    it("puts a lifted slime down gently when the freeze starts", async () => {
      const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
      await h.engine.start({} as HTMLCanvasElement, size);
      h.runIdle();
      h.frame(1);
      h.engine.setFrozen(true);
      expect(h.engine.lifting).toBe(false);
      expect(h.engine.frozen).toBe(true);
    });
  });

  it("shows the status animation, holds quick changes and plays end once for an observed end", async () => {
    const working = (kind: string, state = "working") =>
      ({ sessionId: "s1", projectId: "a", state, activity: { kind } }) as unknown as Session;
    const projects = [project("a", "#E5484D")];
    const h = setup({ projects, sessions: [working("thinking")], phase: "live" });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(0);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.anim).toBe("think");
    // A change within the hold waits; the latest one shows when the hold ends.
    h.set({ projects, sessions: [working("writing")], phase: "live" });
    h.set({ projects, sessions: [working("searching")], phase: "live" });
    h.frame(500);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.anim).toBe("think");
    h.frame(2000);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.anim).toBe("search");
    // An observed end plays end (frames 0..7 at 6 fps), then the slime leaves.
    h.set({ projects, sessions: [working("idle", "ended")], phase: "live" });
    h.frame(2000 + 500);
    const mid = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(mid.anim).toBe("end");
    expect(mid.frame).toBe(3);
    h.frame(2000 + 5000);
    expect(h.renderer.draws.at(-1)).toEqual([]);
  });

  it("refreshes the canvas summary at most every 5 s", async () => {
    const calls: SummaryCounts[] = [];
    const projects = [project("a", "#E5484D")];
    const h = setup({ projects, sessions: [session("s1", "a")] }, (c) => calls.push(c));
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ total: 1, idle: 1 });
    h.set({ projects, sessions: [session("s1", "a"), session("s2", "a")] });
    h.frame(4000);
    expect(calls).toHaveLength(1);
    h.frame(5000);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ total: 2 });
    h.frame(11000);
    expect(calls).toHaveLength(2);
  });

  it("raises and glows the selected slime once its sel atlas is baked, and drops it after", async () => {
    const projects = [project("a", "#E5484D")];
    const h = setup({ projects, sessions: [session("s1", "a"), session("s2", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.engine.select({ sessionId: "s1", agentId: null });
    h.frame(0);
    // Raised at once, without glow until the `sel` atlas is baked.
    let draws = h.renderer.draws.at(-1) as SlimeDraw[];
    const raised = draws.find((d) => d.id === "s:s1") as SlimeDraw;
    expect(raised.z).toBeGreaterThan(1e5);
    expect(raised.glow).toBe(false);
    expect(draws.find((d) => d.id === "s:s2")?.z).toBeLessThan(1e5);
    h.runIdle();
    h.frame(16);
    draws = h.renderer.draws.at(-1) as SlimeDraw[];
    const glowing = draws.filter((d) => d.atlas.endsWith("|sel"));
    expect(glowing.map((d) => d.id)).toEqual(["s:s1"]);
    expect(glowing[0]?.glow).toBe(true);
    expect(h.renderer.atlases.has(atlasKey(0, "#E5484D", "main", true))).toBe(true);
    // A missing id raises and glows nothing; the unused sel atlas is dropped.
    h.engine.select({ sessionId: "nope", agentId: null });
    h.frame(32);
    draws = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(draws.every((d) => d.z < 1e5 && !d.glow)).toBe(true);
    // The unused sel atlas is kept for the eviction grace (FB-46 S3), then dropped.
    expect(h.renderer.dropped).not.toContain(atlasKey(0, "#E5484D", "main", true));
    h.frame(32 + ATLAS_EVICT_MS + 6000);
    expect(h.renderer.dropped).toContain(atlasKey(0, "#E5484D", "main", true));
    h.engine.select(null);
    h.frame(48 + ATLAS_EVICT_MS + 6000);
    expect((h.renderer.draws.at(-1) as SlimeDraw[]).every((d) => !d.glow)).toBe(true);
  });

  it("draws subagents small at min(subagentScale, scale) / scale from their own atlas, raised with the group", async () => {
    const projects = [project("a", "#E5484D")];
    const sub: SubStatus = { sessionId: "s1", agentId: "g1", projectId: "a", state: "running" };
    const h = setup({
      projects,
      sessions: [session("s1", "a"), session("s2", "a")],
      subagents: [sub],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    h.frame(0);
    let draws = h.renderer.draws.at(-1) as SlimeDraw[];
    const d = draws.find((x) => x.id === "a:s1:g1") as SlimeDraw;
    expect(d.atlas).toBe(atlasKey(0, "#E5484D", "sub"));
    expect(d.anim).toBe("sub-in");
    expect(d.size).toBeCloseTo(1);
    h.settings.set({ subagentScale: 2 });
    h.frame(1);
    draws = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(draws.find((x) => x.id === "a:s1:g1")?.size).toBeCloseTo(2 / 3);
    expect(draws.find((x) => x.id === "s:s1")?.size).toBe(1);
    // Selecting the subagent raises its main slime and it, not the other session.
    h.engine.select({ sessionId: "s1", agentId: "g1" });
    h.frame(2);
    draws = h.renderer.draws.at(-1) as SlimeDraw[];
    expect(
      draws
        .filter((x) => x.z > 1e5)
        .map((x) => x.id)
        .sort(),
    ).toEqual(["a:s1:g1", "s:s1"]);
    expect(h.engine.drawn).toBe(3);
    // The click target of a hit subagent slime is its conversation.
    h.renderer.hitId = "a:s1:g1";
    expect(h.engine.pick(5, 5)).toEqual({ sessionId: "s1", agentId: "g1" });
    h.renderer.hitId = "s:s2";
    expect(h.engine.pick(5, 5)).toEqual({ sessionId: "s2", agentId: null });
    h.renderer.hitId = null;
    expect(h.engine.pick(5, 5)).toBeNull();
  });

  it("blinks the unseen dot every 600 ms over idle and asleep slimes only, steady under reduced motion", async () => {
    const mk = (id: string, state: string, unseen: string | null) =>
      ({ sessionId: id, projectId: "a", state, unseenTurnEndAt: unseen }) as unknown as Session;
    const projects = [project("a", "#E5484D")];
    const h = setup({
      projects,
      sessions: [
        mk("s1", "idle", "2026-12-09T10:00:00Z"),
        mk("s2", "asleep", "2026-12-09T10:00:00Z"),
        mk("s3", "working", "2026-12-09T10:00:00Z"),
        mk("s4", "idle", null),
      ],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    const dots = (t: number) => {
      h.frame(t);
      const draws = h.renderer.draws.at(-1) as SlimeDraw[];
      return draws
        .filter((d) => d.anim === "dot")
        .map((d) => d.id)
        .sort();
    };
    expect(dots(0)).toEqual(["d:s1", "d:s2"]);
    expect(dots(599)).toEqual(["d:s1", "d:s2"]);
    expect(dots(600)).toEqual([]);
    expect(dots(1199)).toEqual([]);
    expect(dots(1200)).toEqual(["d:s1", "d:s2"]);
    const draws = h.renderer.draws.at(-1) as SlimeDraw[];
    const dot = draws.find((d) => d.id === "d:s1") as SlimeDraw;
    const owner = draws.find((d) => d.id === "s:s1") as SlimeDraw;
    expect(dot.hit).toBe(false);
    expect(owner.hit).toBe(true);
    expect(dot.z).toBe(owner.z + 0.5);
    expect(dot.atlas).toBe(atlasKey(0, "#E5484D"));
    h.engine.setReducedMotion(true);
    expect(dots(600)).toEqual(["d:s1", "d:s2"]);
    // Seen anywhere: the dot goes away.
    h.set({ projects, sessions: [mk("s1", "idle", null)] });
    expect(dots(1300)).toEqual([]);
  });

  it("counts subagents in the summary", async () => {
    const calls: SummaryCounts[] = [];
    const projects = [project("a", "#E5484D")];
    const subs: SubStatus[] = [
      { sessionId: "s1", agentId: "g1", projectId: "a", state: "running" },
      { sessionId: "s1", agentId: "g2", projectId: "a", state: "flagged_stuck" },
    ];
    const h = setup({ projects, sessions: [session("s1", "a")], subagents: subs }, (c) =>
      calls.push(c),
    );
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(0);
    expect(calls[0]).toMatchObject({ total: 1, subagents: 2 });
    h.frame(5000);
    // `sub-in` is over: the flagged one now shows stuck and counts there.
    expect(calls.at(-1)).toMatchObject({ total: 1, subagents: 2, stuck: 1 });
  });

  it("never touches the canvas when destroyed while the renderer loads", async () => {
    const h = setup({ projects: [], sessions: [] });
    const started = h.engine.start({} as HTMLCanvasElement, size);
    h.engine.destroy();
    await started;
    expect(h.renderer.mounted).toBe(false);
    expect(h.renderer.destroyed).toBe(true);
  });

  it("destroys the renderer and rethrows when mount fails", async () => {
    const renderer = new FakeRenderer();
    renderer.mount = async () => {
      throw new Error("no webgl");
    };
    const engine = new MeadowEngine({
      roster: { getState: () => ({ projects: [], sessions: [] }), subscribe: () => () => {} },
      settings: createSettingsStore(),
      createRenderer: async () => renderer,
    });
    await expect(engine.start({} as HTMLCanvasElement, size)).rejects.toThrow("no webgl");
    expect(renderer.destroyed).toBe(true);
  });
});

describe("destroy releases everything (FB-46)", () => {
  it("destroys the renderer's atlases, empties the caches and leaves no listener, frame or bake", async () => {
    const renderer = new FakeRenderer();
    const listeners = new Set<() => void>();
    let pendingFrame: number | null = null;
    let nextHandle = 1;
    const idle: Array<() => void> = [];
    let rosterListeners = 0;
    const state = { projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] };
    const engine = new MeadowEngine({
      roster: {
        getState: () => state,
        subscribe: () => {
          rosterListeners++;
          return () => {
            rosterListeners--;
          };
        },
      },
      settings: createSettingsStore(),
      createRenderer: async () => renderer,
      raf: () => {
        pendingFrame = nextHandle++;
        return pendingFrame;
      },
      caf: (h) => {
        if (h === pendingFrame) pendingFrame = null;
      },
      doc: {
        hidden: false,
        addEventListener: (_t: string, l: () => void) => void listeners.add(l),
        removeEventListener: (_t: string, l: () => void) => void listeners.delete(l),
      },
      idle: (task) => idle.push(task),
      perf: () => 0,
    });
    await engine.start({} as HTMLCanvasElement, size);
    idle.shift()?.();
    expect(renderer.atlases.size).toBe(1);
    expect(engine.atlasMB).toBeGreaterThan(0);
    expect(listeners.size).toBe(1);
    expect(rosterListeners).toBeGreaterThan(0);
    expect(pendingFrame).not.toBeNull();

    engine.destroy();

    expect(renderer.destroyed).toBe(true);
    expect(engine.atlasMB).toBe(0);
    expect(listeners.size).toBe(0);
    expect(rosterListeners).toBe(0);
    expect(pendingFrame).toBeNull();
    // A bake slot that was already queued does nothing and schedules no more work.
    for (const task of idle.splice(0)) task();
    expect(idle).toHaveLength(0);
  });
});

describe("sprite copy diet (FB-46 S2)", () => {
  const roster = { projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] };

  it("holds no decoded CPU copy once atlases are on the GPU, while atlasMB still counts them", async () => {
    const h = setup(roster);
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    expect(h.engine.atlasMB).toBeGreaterThan(0);
    expect(h.engine.cpuMB).toBe(0);
  });

  it("reports the CPU copy while a renderer still holds it, and forgets it with the atlas", async () => {
    const h = setup(roster);
    h.renderer.releaseCpu = false;
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    expect(h.engine.cpuMB).toBeCloseTo(h.engine.atlasMB, 6);
    expect(h.engine.cpuMB).toBeGreaterThan(0);
    h.renderer.dropAtlas([...h.renderer.atlases.keys()][0] as string);
    expect(h.engine.cpuMB).toBe(0);
  });

  it("re-bakes a GPU-lost atlas on demand instead of keeping its source", async () => {
    const h = setup(roster);
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    const before = h.engine.atlasMB;
    const baked = h.engine.bakeParts.base;
    h.renderer.loseAll();
    expect(h.engine.atlasMB).toBe(0);
    expect(h.renderer.atlases.size).toBe(0);
    h.runIdle();
    expect(h.engine.bakeParts.base).toBe(baked + 1);
    expect(h.engine.atlasMB).toBeCloseTo(before, 6);
    expect(h.renderer.atlases.size).toBeGreaterThan(0);
  });
});

describe("bake on demand and eviction (FB-46 S3)", () => {
  const red = project("a", "#E5484D");
  const blue = project("b", "#0090FF");

  /** Runs the frame clock; returns the engine clock after. */
  const advance = (h: ReturnType<typeof setup>, from: number, ms: number) => {
    let t = from;
    const end = from + ms;
    while (t < end) {
      t += 1000;
      h.frame(t);
    }
    return t;
  };

  it("bakes only the colours in use, a new colour through the idle queue without stalling frames", async () => {
    const h = setup({ projects: [red, blue], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.frame(1);
    // Project b has no slime: its colour is never baked.
    expect(h.renderer.atlases.has(atlasKey(0, "#0090FF"))).toBe(false);
    expect(h.engine.bakeParts.base).toBe(1);
    const one = h.engine.atlasMB;
    expect(one).toBeGreaterThan(0);
    // A new colour arrives: frames keep drawing the first slime; the bake waits for an idle slot.
    h.set({ projects: [red, blue], sessions: [session("s1", "a"), session("s2", "b")] });
    h.frame(2);
    expect((h.renderer.draws.at(-1) as SlimeDraw[]).some((d) => d.id === "s:s1")).toBe(true);
    expect(h.engine.atlasMB).toBe(one);
    expect(h.pendingIdle()).toBeGreaterThan(0);
    h.runIdle();
    expect(h.engine.bakeParts.base).toBe(2);
    expect(h.engine.atlasMB).toBeCloseTo(one * 2, 6);
  });

  it("bakes the extra part only when a slime asks for it, and the memory grows by that part", async () => {
    const h = setup({ projects: [red], sessions: [session("s1", "a")] }, undefined, {
      idleTurnMs: [300, 600],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    const base = h.engine.atlasMB;
    h.frame(0);
    h.frame(100);
    h.runIdle();
    expect(h.engine.bakeParts.extra).toBe(0);
    expect(h.engine.atlasMB).toBe(base);
    // The idle turn puts the slime on its second variant: the extra part is queued and baked.
    advance(h, 100, 3000);
    h.runIdle();
    expect(h.engine.bakeParts.extra).toBe(1);
    expect(h.engine.atlasMB).toBeGreaterThan(base);
  });

  it("keeps an unused colour for the eviction grace, then drops it", async () => {
    const h = setup({ projects: [red, blue], sessions: [session("s1", "a"), session("s2", "b")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    let t = 0;
    h.frame(t);
    const both = h.engine.atlasMB;
    // Session s2 ends and its slime leaves: the blue atlas is unused from here on.
    h.set({ projects: [red, blue], sessions: [session("s1", "a")] });
    t = advance(h, t, 5000);
    expect(h.renderer.atlases.has(atlasKey(0, "#0090FF"))).toBe(true);
    expect(h.engine.atlasMB).toBe(both);
    t = advance(h, t, ATLAS_EVICT_MS + 10_000);
    expect(h.renderer.atlases.has(atlasKey(0, "#0090FF"))).toBe(false);
    expect(h.renderer.atlases.has(atlasKey(0, "#E5484D"))).toBe(true);
    expect(h.engine.atlasMB).toBeCloseTo(both / 2, 6);
  });

  it("draws a colour that returns inside the grace at once, without a re-bake", async () => {
    const h = setup({ projects: [red, blue], sessions: [session("s1", "a"), session("s2", "b")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    let t = 0;
    h.frame(t);
    h.set({ projects: [red, blue], sessions: [session("s1", "a")] });
    t = advance(h, t, 20_000);
    expect(h.renderer.atlases.has(atlasKey(0, "#0090FF"))).toBe(true);
    const baked = h.engine.bakeParts.base;
    h.set({ projects: [red, blue], sessions: [session("s1", "a"), session("s3", "b")] });
    t = advance(h, t, 2000);
    h.runIdle();
    expect(h.engine.bakeParts.base).toBe(baked);
    expect(
      (h.renderer.draws.at(-1) as SlimeDraw[]).some((d) => d.atlas === atlasKey(0, "#0090FF")),
    ).toBe(true);
    // Back in use, it is not evicted when the grace passes.
    advance(h, t, ATLAS_EVICT_MS + 10_000);
    expect(h.renderer.atlases.has(atlasKey(0, "#0090FF"))).toBe(true);
  });
  it("drops a replaced colour's parts at once, extra included, and a stale one after a translucency change", async () => {
    const h = setup({ projects: [red, blue], sessions: [session("s1", "a")] }, undefined, {
      idleTurnMs: [300, 600],
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    let t = advance(h, 0, 3000);
    h.runIdle();
    const old = atlasKey(0, "#E5484D");
    expect(h.renderer.atlases.has(`${old}|x`)).toBe(true);
    const green = { ...red, color: "#30A46C" };
    h.set({ projects: [green, blue], sessions: [session("s1", "a")] });
    h.runIdle();
    t = advance(h, t, 2000);
    expect(h.renderer.atlases.has(old)).toBe(false);
    expect(h.renderer.atlases.has(`${old}|x`)).toBe(false);
    // An atlas waiting in its grace is not kept stale through a translucency change.
    h.set({ projects: [green, blue], sessions: [] });
    t = advance(h, t, 6000);
    const idle = atlasKey(0, "#30A46C");
    expect(h.renderer.atlases.has(idle)).toBe(true);
    h.settings.set({ translucency: 40 });
    advance(h, t, 2000);
    expect(h.renderer.atlases.has(idle)).toBe(false);
  });
});

describe("lift, carry and drop (AD-91)", () => {
  const projects = [project("a", "#E5484D")];

  async function ready(
    hooks: Pick<EngineDeps, "onClick" | "onGroundClick" | "onNudge"> = {},
    sub = false,
  ) {
    const subagents: SubStatus[] = sub
      ? [{ sessionId: "s1", agentId: "g1", projectId: "a", state: "running" }]
      : [];
    const h = setup({ projects, sessions: [session("s1", "a")], subagents }, undefined, hooks);
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    h.runIdle();
    h.frame(0);
    h.frame(16);
    let t = 16;
    const run = (ms: number) => {
      const end = t + ms;
      while (t < end) {
        t += 16;
        h.frame(t);
      }
    };
    const draw = (id: string) => h.renderer.draws.at(-1)?.find((d) => d.id === id);
    const at = (id: string) => {
      const d = draw(id) as SlimeDraw;
      return { x: d.x * 3, y: d.y * 3 };
    };
    return { h, run, draw, at, time: () => t };
  }

  it("a click is reported and lifts nothing", async () => {
    const clicks: unknown[] = [];
    const { h, run, draw } = await ready({ onClick: (c) => clicks.push(c) });
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(100, 100, 100);
    h.engine.pointerUp(100, 100, 200);
    run(400);
    expect(clicks).toEqual([{ sessionId: "s1", agentId: null }]);
    expect(draw("h:s:s1")).toBeUndefined();
    expect((draw("s:s1") as SlimeDraw).z).toBeLessThan(1e6);
  });

  it("a ground click deselects only with a selection (FB-56)", async () => {
    let grounds = 0;
    const { h } = await ready({ onGroundClick: () => grounds++ });
    h.renderer.hitId = null;
    h.engine.pointerDown(400, 300, 100);
    h.engine.pointerUp(400, 300, 200);
    expect(grounds).toBe(0);
    h.engine.select({ sessionId: "s1", agentId: null });
    h.engine.pointerDown(400, 300, 300);
    h.engine.pointerUp(400, 300, 400);
    expect(grounds).toBe(1);
    h.engine.pointerDown(400, 300, 500);
    h.engine.pointerMove(440, 300, 520);
    h.engine.pointerUp(440, 300, 540);
    expect(grounds).toBe(1);
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(100, 100, 600);
    h.engine.pointerUp(100, 100, 700);
    expect(grounds).toBe(1);
  });

  it("holding lifts the slime above all others with a shadow, starting at height 0", async () => {
    const { h, run, draw } = await ready();
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(100, 100, h.now());
    run(200);
    expect(h.engine.lifting).toBe(false);
    run(100);
    expect(h.engine.lifting).toBe(true);
    const d = draw("s:s1") as SlimeDraw;
    expect(d.z).toBeGreaterThan(2e6);
    expect(d.anim).toBe("lift-in");
    expect(d.lift).toBe(0);
    const shadow = draw("h:s:s1") as SlimeDraw;
    expect(shadow).toMatchObject({ anim: "shadow", hit: false, x: d.x, y: d.y });
    expect(shadow.z).toBeLessThan(d.z);
    run(1200);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("lift");
  });

  it("follows the pointer by easing, never beyond liftHeight, and the shadow keeps its x", async () => {
    const { h, run, draw, at } = await ready();
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 10, start.y - 60, h.now() + 20);
    expect(h.engine.lifting).toBe(true);
    h.engine.pointerMove(start.x + 90, start.y - 60, h.now() + 40);
    let last = start.x / 3;
    for (let i = 0; i < 30; i++) {
      run(16);
      const d = draw("s:s1") as SlimeDraw;
      expect(d.lift).toBeLessThanOrEqual(12 + 1e-9);
      expect((draw("h:s:s1") as SlimeDraw).x).toBe(d.x);
      expect(d.x).toBeGreaterThanOrEqual(last);
      last = d.x;
    }
    expect(last * 3).toBeGreaterThan(start.x + 50);
  });

  it("a gentle drop lands where it was dropped, plays land, and sends no nudge", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, at } = await ready({ onNudge: (n) => nudges.push(n) });
    h.settings.set({ moveSpeed: 0 });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 10, start.y - 20, h.now() + 20);
    h.engine.pointerMove(start.x + 40, start.y - 50, h.now() + 40);
    run(600);
    h.engine.pointerUp(start.x + 40, start.y - 50, h.now());
    run(100);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("lift");
    expect((draw("h:s:s1") as SlimeDraw).lift).toBe(0);
    run(160);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("land");
    // FB-55: the land rows carry no shadow of their own, so the ground shadow stays under them.
    const landing = draw("s:s1") as SlimeDraw;
    expect(draw("h:s:s1")).toMatchObject({
      anim: "shadow",
      hit: false,
      lift: 0,
      x: landing.x,
      y: landing.y,
    });
    expect((draw("h:s:s1") as SlimeDraw).z).toBeLessThan(landing.z);
    const dropped = at("s:s1");
    run(2000);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("idle");
    expect(draw("h:s:s1")).toBeUndefined();
    expect(at("s:s1")).toEqual(dropped);
    expect(dropped.x).toBeGreaterThan(start.x);
    expect(nudges).toEqual([]);
  });

  it("an idle slime wanders on from the drop point", async () => {
    const { h, run, draw, at } = await ready();
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 10, start.y - 20, h.now() + 20);
    h.engine.pointerMove(start.x + 40, start.y - 20, h.now() + 40);
    run(600);
    h.engine.pointerUp(start.x + 40, start.y - 20, h.now());
    run(300);
    const dropped = at("s:s1");
    run(16);
    expect(Math.hypot(at("s:s1").x - dropped.x, at("s:s1").y - dropped.y)).toBeLessThan(2);
    run(8000);
    expect(draw("s:s1")).toBeDefined();
    expect(Math.hypot(at("s:s1").x - dropped.x, at("s:s1").y - dropped.y)).toBeGreaterThan(5);
  });

  it("a slam plays slam at the shadow point and nudges once", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, at } = await ready({ onNudge: (n) => nudges.push(n) });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x, start.y - 60, h.now() + 20);
    run(600);
    const t = h.now();
    h.engine.pointerMove(start.x, start.y - 60, t);
    h.engine.pointerUp(start.x, start.y - 60 + 100, t + 80);
    run(32);
    expect(nudges).toEqual([{ sessionId: "s1", agentId: null }]);
    const d = draw("s:s1") as SlimeDraw;
    expect(d.anim).toBe("slam");
    expect(d.lift).toBe(0);
    expect(draw("h:s:s1")).toBeUndefined();
    run(2000);
    expect(nudges).toHaveLength(1);
  });

  it("a shake and a gentle release nudge once, when it lands", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, at } = await ready({ onNudge: (n) => nudges.push(n) });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    let x = start.x;
    for (let i = 0; i < 8; i++) {
      x += i % 2 === 0 ? 40 : -40;
      run(48);
      h.engine.pointerMove(x, start.y - 20, h.now());
    }
    expect((draw("s:s1") as SlimeDraw).anim).toBe("shake");
    expect(nudges).toEqual([]);
    h.engine.pointerUp(x, start.y - 20, h.now());
    expect(nudges).toEqual([]);
    run(400);
    expect(nudges).toHaveLength(1);
  });

  /** Shakes the slime and lets it go gently; returns after the pointer is up. */
  async function shaken(hooks: Pick<EngineDeps, "onClick" | "onNudge"> = {}) {
    const r = await ready(hooks);
    const { h, run, at } = r;
    h.settings.set({ moveSpeed: 0 });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    let x = start.x;
    for (let i = 0; i < 8; i++) {
      x += i % 2 === 0 ? 40 : -40;
      run(48);
      h.engine.pointerMove(x, start.y - 20, h.now());
    }
    const shakeAt = h.now();
    h.engine.pointerUp(x, start.y - 20, h.now());
    return { ...r, start, x, shakeAt };
  }

  /** Shakes the slime and keeps holding it; `shake(n)` shakes again. */
  async function shakenHeld(hooks: Pick<EngineDeps, "onClick" | "onNudge"> = {}) {
    const r = await ready(hooks);
    const { h, run, at } = r;
    h.settings.set({ moveSpeed: 0 });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    let x = start.x;
    const shake = (): number => {
      for (let i = 0; i < 8; i++) {
        x += i % 2 === 0 ? 40 : -40;
        run(48);
        h.engine.pointerMove(x, start.y - 20, h.now());
      }
      return h.now();
    };
    const shakeAt = shake();
    return {
      ...r,
      start,
      shake,
      shakeAt,
      release: () => h.engine.pointerUp(x, start.y - 20, h.now()),
    };
  }

  /** When the dizzy timer of gesture 0 ends, given the last shake reversal. */
  const dizzyEnd = (shakeAt: number): number => shakeAt + SHAKE_WINDOW_MS + dizzyMs("s:s1", 0);

  /** Steps in 16 ms until `until` (ms on the harness clock). */
  const runTo = (run: (ms: number) => void, h: { now(): number }, until: number): void => {
    while (h.now() < until) run(16);
  };

  const animOf = (draw: (id: string) => unknown): string | undefined =>
    (draw("s:s1") as SlimeDraw | undefined)?.anim;

  it("dizziness starts in the air as soon as the shake is seen, and the slime stays held", async () => {
    const { h, run, draw, shakeAt } = await shakenHeld();
    expect(animOf(draw)).toBe("shake");
    run(400);
    expect(h.now()).toBeGreaterThan(shakeAt);
    const d = draw("s:s1") as SlimeDraw;
    expect(d.anim).toBe("lift-dizzy");
    expect(draw("h:s:s1")).toBeDefined();
    expect(h.engine.lifting).toBe(true);
  });

  it("the timer starts when the shaking stops, and the dizzy air pose ends with it, still held", async () => {
    const { h, run, draw, shakeAt } = await shakenHeld();
    const end = dizzyEnd(shakeAt);
    expect(end - shakeAt).toBeGreaterThanOrEqual(SHAKE_WINDOW_MS + DIZZY_MIN_MS);
    expect(end - shakeAt).toBeLessThanOrEqual(SHAKE_WINDOW_MS + DIZZY_MAX_MS);
    runTo(run, h, end - 100);
    expect(animOf(draw)).toBe("lift-dizzy");
    runTo(run, h, end + 100);
    expect(animOf(draw)).toBe("lift");
    expect(draw("h:s:s1")).toBeDefined();
    expect(h.engine.lifting).toBe(true);
  });

  it("shaking again restarts the timer", async () => {
    const { h, run, draw, shake, shakeAt } = await shakenHeld();
    runTo(run, h, shakeAt + 1500);
    const again = shake();
    // The first timer would have ended by now or soon after; the second one has not started.
    runTo(run, h, dizzyEnd(shakeAt) + 100);
    expect(animOf(draw)).toBe("lift-dizzy");
    runTo(run, h, dizzyEnd(again) - 100);
    expect(animOf(draw)).toBe("lift-dizzy");
    runTo(run, h, dizzyEnd(again) + 100);
    expect(animOf(draw)).toBe("lift");
  });

  it("let go before the timer ends: it lands and stays dizzy on the ground for the rest of it", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, release, shakeAt } = await shakenHeld({ onNudge: (n) => nudges.push(n) });
    runTo(run, h, shakeAt + 1000);
    release();
    run(32);
    expect(["lift-dizzy", "lift", "land"]).toContain(animOf(draw));
    runTo(run, h, shakeAt + 1900);
    expect(["land", "dizzy"]).toContain(animOf(draw));
    expect(nudges).toEqual([{ sessionId: "s1", agentId: null }]);
    const end = dizzyEnd(shakeAt);
    runTo(run, h, end - 100);
    expect(animOf(draw)).toBe("dizzy");
    expect((draw("s:s1") as SlimeDraw).lift).toBe(0);
    runTo(run, h, end + 100);
    expect(animOf(draw)).toBe("idle");
    expect(nudges).toHaveLength(1);
  });

  it("let go after the timer ended: a plain landing, no dizzy, the send unchanged", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, release, shakeAt } = await shakenHeld({ onNudge: (n) => nudges.push(n) });
    runTo(run, h, dizzyEnd(shakeAt) + 200);
    expect(animOf(draw)).toBe("lift");
    release();
    for (let i = 0; i < 300; i++) {
      run(16);
      expect(animOf(draw)).not.toBe("dizzy");
      expect(animOf(draw)).not.toBe("lift-dizzy");
    }
    expect(nudges).toEqual([{ sessionId: "s1", agentId: null }]);
  });

  it("dizziness in the air never delays the status send", async () => {
    const nudges: unknown[] = [];
    const { h, run, release, shakeAt } = await shakenHeld({ onNudge: (n) => nudges.push(n) });
    runTo(run, h, shakeAt + 600);
    expect(nudges).toEqual([]);
    const up = h.now();
    release();
    run(600);
    expect(nudges).toHaveLength(1);
    expect(h.now() - up).toBeLessThanOrEqual(700);
  });

  /** Runs until the slime shows `dizzy`; returns the dizzy window in ms (start to first frame without it). */
  function dizzyWindow(
    run: (ms: number) => void,
    draw: (id: string) => unknown,
    h: { now(): number },
  ): number {
    let began = -1;
    for (let i = 0; i < 200 && began < 0; i++) {
      run(16);
      if ((draw("s:s1") as SlimeDraw | undefined)?.anim === "dizzy") began = h.now();
    }
    expect(began).toBeGreaterThan(0);
    let ended = -1;
    for (let i = 0; i < 600 && ended < 0; i++) {
      run(16);
      if ((draw("s:s1") as SlimeDraw | undefined)?.anim !== "dizzy") ended = h.now();
    }
    expect(ended).toBeGreaterThan(0);
    return ended - began;
  }

  it("a slime that landed after a shake stays dizzy until the timer of the shake's end, then settles to its state", async () => {
    const { h, run, draw, shakeAt } = await shaken();
    dizzyWindow(run, draw, h); // lands, then dizzy on the ground until the timer ends
    const end = dizzyEnd(shakeAt);
    expect(Math.abs(h.now() - end)).toBeLessThan(48);
    expect(end - shakeAt).toBeGreaterThanOrEqual(SHAKE_WINDOW_MS + DIZZY_MIN_MS);
    expect(end - shakeAt).toBeLessThanOrEqual(SHAKE_WINDOW_MS + DIZZY_MAX_MS);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("idle");
  });

  it("the dizzy loop cycles its frames on the ground", async () => {
    const { run, draw } = await shaken();
    const frames = new Set<number>();
    for (let i = 0; i < 400; i++) {
      run(16);
      const d = draw("s:s1") as SlimeDraw | undefined;
      if (d?.anim === "dizzy") frames.add(d.frame);
    }
    expect(frames.size).toBeGreaterThan(4);
  });

  it("the status send goes out at the landing and the dizzy tail neither delays nor repeats it", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw } = await shaken({ onNudge: (n) => nudges.push(n) });
    expect(nudges).toEqual([]);
    run(600);
    expect(nudges).toEqual([{ sessionId: "s1", agentId: null }]);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("dizzy");
    expect(h.engine.lifting).toBe(false);
    run(6000);
    expect(nudges).toHaveLength(1);
  });

  it("a slam without a shake has no dizzy tail, and neither has a gentle drop", async () => {
    const { h, run, draw, at } = await ready();
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x, start.y - 60, h.now() + 20);
    run(600);
    const t = h.now();
    h.engine.pointerMove(start.x, start.y - 60, t);
    h.engine.pointerUp(start.x, start.y - 60 + 100, t + 80);
    for (let i = 0; i < 300; i++) {
      run(16);
      expect((draw("s:s1") as SlimeDraw).anim).not.toBe("dizzy");
    }
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 10, start.y - 20, h.now() + 20);
    h.engine.pointerMove(start.x + 40, start.y - 50, h.now() + 40);
    run(600);
    h.engine.pointerUp(start.x + 40, start.y - 50, h.now());
    for (let i = 0; i < 300; i++) {
      run(16);
      expect((draw("s:s1") as SlimeDraw).anim).not.toBe("dizzy");
    }
  });

  it("a new gesture cuts the dizzy tail short, and a later plain gesture is not dizzy", async () => {
    const { h, run, draw, at } = await shaken();
    run(800);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("dizzy");
    const now = at("s:s1");
    h.engine.pointerDown(now.x, now.y - 20, h.now());
    h.engine.pointerMove(now.x + 10, now.y - 20, h.now() + 20);
    run(48);
    expect(["lift-in", "lift"]).toContain((draw("s:s1") as SlimeDraw).anim);
    h.engine.pointerUp(now.x + 10, now.y - 20, h.now());
    for (let i = 0; i < 300; i++) {
      run(16);
      expect((draw("s:s1") as SlimeDraw).anim).not.toBe("dizzy");
    }
  });

  it("selecting the dizzy slime cuts the tail short; one already selected stays dizzy", async () => {
    const a = await shaken();
    a.run(800);
    expect((a.draw("s:s1") as SlimeDraw).anim).toBe("dizzy");
    a.h.engine.select({ sessionId: "s1", agentId: null });
    a.run(48);
    expect((a.draw("s:s1") as SlimeDraw).anim).not.toBe("dizzy");

    const b = await ready();
    b.h.engine.select({ sessionId: "s1", agentId: null });
    b.run(100);
    b.h.settings.set({ moveSpeed: 0 });
    const start = b.at("s:s1");
    b.h.renderer.hitId = "s:s1";
    b.h.engine.pointerDown(start.x, start.y - 20, b.h.now());
    let x = start.x;
    for (let i = 0; i < 8; i++) {
      x += i % 2 === 0 ? 40 : -40;
      b.run(48);
      b.h.engine.pointerMove(x, start.y - 20, b.h.now());
    }
    b.h.engine.pointerUp(x, start.y - 20, b.h.now());
    b.run(800);
    expect((b.draw("s:s1") as SlimeDraw).anim).toBe("dizzy");
  });

  it("an urgent state (call) cuts the dizzy tail short", async () => {
    const { h, run, draw } = await shaken();
    run(800);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("dizzy");
    h.set({
      projects,
      sessions: [{ ...session("s1", "a"), state: "waiting" } as unknown as Session],
    });
    run(64);
    expect((draw("s:s1") as SlimeDraw).anim).toBe("call");
  });

  it("Esc, pointercancel or a hidden page puts it down with no nudge", async () => {
    const nudges: unknown[] = [];
    const { h, run, draw, at } = await ready({ onNudge: (n) => nudges.push(n) });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    let x = start.x;
    for (let i = 0; i < 8; i++) {
      x += i % 2 === 0 ? 40 : -40;
      run(48);
      h.engine.pointerMove(x, start.y - 20, h.now());
    }
    h.engine.cancelGesture();
    run(600);
    expect(nudges).toEqual([]);
    expect(h.engine.lifting).toBe(false);
    expect((draw("s:s1") as SlimeDraw).z).toBeLessThan(1e6);
  });

  it("a press after a lost release puts the held slime down with no nudge (nothing stays lifted)", async () => {
    const nudges: unknown[] = [];
    const { h, run, at } = await ready({ onNudge: (n) => nudges.push(n) });
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    let x = start.x;
    for (let i = 0; i < 8; i++) {
      x += i % 2 === 0 ? 40 : -40;
      run(48);
      h.engine.pointerMove(x, start.y - 20, h.now());
    }
    expect(h.engine.lifting).toBe(true);
    // The pointerup never came; the next press lands on empty ground.
    h.renderer.hitId = null;
    expect(h.engine.pointerDown(10, 10, h.now())).toBe(false);
    expect(h.engine.lifting).toBe(false);
    h.engine.pointerUp(10, 10, h.now() + 50);
    run(1000);
    expect(nudges).toEqual([]);
    // The hand is free again: the slime lifts on the next hold.
    h.renderer.hitId = "s:s1";
    const p = at("s:s1");
    h.engine.pointerDown(p.x, p.y - 20, h.now());
    run(300);
    expect(h.engine.lifting).toBe(true);
  });

  it("keeps the carried slime inside its project's region", async () => {
    const { h, run, draw, at } = await ready();
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 5, start.y - 25, h.now() + 20);
    h.engine.pointerMove(5000, -5000, h.now() + 40);
    run(1500);
    const d = draw("s:s1") as SlimeDraw;
    // Region of the only project: INSET x 12, top 42 in art px of a 266 x 200 field.
    expect(d.x).toBeLessThanOrEqual(266 - 12 + 1e-6);
    expect(d.y).toBeGreaterThanOrEqual(42 - 1e-6);
  });

  it("holds a lifted subagent within its radius of the parent", async () => {
    const { h, run, draw, at } = await ready({}, true);
    run(5000);
    const parent = draw("s:s1") as SlimeDraw;
    const sub = at("a:s1:g1");
    h.renderer.hitId = "a:s1:g1";
    h.engine.pointerDown(sub.x, sub.y - 10, h.now());
    h.engine.pointerMove(sub.x + 5, sub.y - 10, h.now() + 20);
    h.engine.pointerMove(5000, 5000, h.now() + 40);
    run(1500);
    const d = draw("a:s1:g1") as SlimeDraw;
    const p = draw("s:s1") as SlimeDraw;
    expect(Math.hypot(d.x - p.x, d.y - p.y)).toBeLessThanOrEqual(28 + 1e-6);
    expect(parent).toBeDefined();
  });

  it("an idle slime plays a walk cycle while it moves and idle while it rests (FB-30 part 2)", async () => {
    const { h, run, draw } = await ready();
    h.settings.set({ moveSpeed: 20 });
    const seen = new Set<string>();
    let moved = 0;
    let last = draw("s:s1") as SlimeDraw;
    for (let i = 0; i < 1500; i++) {
      run(16);
      const d = draw("s:s1") as SlimeDraw;
      seen.add(d.anim);
      if (d.anim.startsWith("walk-")) {
        expect(d.frame).toBeGreaterThanOrEqual(0);
        expect(d.frame).toBeLessThan(8);
      }
      if (d.x !== last.x || d.y !== last.y) {
        // It moves only while a walk plays.
        expect(d.anim.startsWith("walk-")).toBe(true);
        moved++;
      }
      last = d;
    }
    expect(moved).toBeGreaterThan(50);
    expect(seen.has("idle")).toBe(true);
    expect([...seen].some((a) => a.startsWith("walk-"))).toBe(true);
    expect([...seen].every((a) => a === "idle" || /^walk-(hop|creep)-[lr]$/.test(a))).toBe(true);
  });

  it("a held slime never plays the walk", async () => {
    const { h, run, draw } = await ready();
    h.engine.setHeld(new Set(["s:s1"]));
    for (let i = 0; i < 800; i++) {
      run(16);
      expect((draw("s:s1") as SlimeDraw).anim).toBe("idle");
    }
  });

  it("a slime in a hand, falling or landing shows the gesture art, not the walk", async () => {
    const { h, run, draw, at } = await ready();
    run(5000);
    const start = at("s:s1");
    h.renderer.hitId = "s:s1";
    h.engine.pointerDown(start.x, start.y - 20, h.now());
    h.engine.pointerMove(start.x + 10, start.y - 20, h.now() + 20);
    h.engine.pointerMove(start.x + 40, start.y - 50, h.now() + 40);
    const gestures = new Set(["lift-in", "lift", "shake", "land", "slam"]);
    for (let i = 0; i < 40; i++) {
      run(16);
      expect(gestures.has((draw("s:s1") as SlimeDraw).anim)).toBe(true);
    }
    h.engine.pointerUp(start.x + 40, start.y - 50, h.now());
    for (let i = 0; i < 30; i++) {
      run(16);
      const a = (draw("s:s1") as SlimeDraw).anim;
      if (a !== "idle") expect(gestures.has(a)).toBe(true);
    }
  });

  it("a searching slime hops with the search-hop art between looks", async () => {
    const working = {
      sessionId: "s1",
      projectId: "a",
      state: "working",
      activity: { kind: "searching" },
    } as unknown as Session;
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [working], phase: "live" });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    h.runIdle();
    const seen = new Set<string>();
    let hopFrames = 0;
    for (let t = 0; t < 60000; t += 16) {
      h.frame(t);
      const d = h.renderer.draws.at(-1)?.find((x) => x.id === "s:s1");
      if (d === undefined) continue;
      seen.add(d.anim);
      if (d.anim.startsWith("search-hop-")) hopFrames++;
    }
    expect(hopFrames).toBeGreaterThan(100);
    expect([...seen].every((a) => a === "search" || /^search-hop-[lr]$/.test(a))).toBe(true);
    expect(seen.has("search")).toBe(true);
  });

  it("a held slime stands still", async () => {
    const { h, run, draw } = await ready();
    h.engine.setHeld(new Set(["s:s1"]));
    const before = draw("s:s1") as SlimeDraw;
    run(12000);
    const after = draw("s:s1") as SlimeDraw;
    expect([after.x, after.y]).toEqual([before.x, before.y]);
  });
});

describe("variants, the arrival and the bake slices (E05 story 5)", () => {
  const projects = [project("a", "#E5484D")];

  /** `withExtra`: a short idle turn puts the slime on variant 2, which asks for the extra part (FB-46 S3). */
  async function ready(idleTurnMs?: [number, number], withExtra = false) {
    const h = setup({ projects, sessions: [session("s1", "a")] }, undefined, {
      idleTurnMs: withExtra ? [300, 600] : idleTurnMs,
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    // The base atlas (no subagents, no selection); the extra part only when asked for.
    h.runIdle();
    h.frame(0);
    let t = 0;
    const run = (ms: number) => {
      const end = t + ms;
      while (t < end) {
        t += 16;
        h.frame(t);
      }
    };
    const draw = (id: string) => h.renderer.draws.at(-1)?.find((d) => d.id === id) as SlimeDraw;
    if (withExtra) {
      run(1500);
      h.runIdle();
      run(16);
    }
    return { h, run, draw };
  }

  it("bakes the base atlas first and the extra atlas only once a slime asks for it, with the same cell", async () => {
    const plain = await ready();
    plain.run(5000);
    plain.h.runIdle();
    // A slime resting on its first variant never asks for the other variants.
    expect(plain.h.engine.bakeParts).toEqual({ base: 1, extra: 0, wait: 0 });
    const { h } = await ready(undefined, true);
    const base = h.renderer.atlases.get(atlasKey(0, "#E5484D")) as BakedAtlas;
    const extra = h.renderer.atlases.get(`${atlasKey(0, "#E5484D")}|x`) as BakedAtlas;
    expect(base.anims["idle.1"]).toBeDefined();
    expect(base.anims["idle.2"]).toBeUndefined();
    expect(extra.anims["idle.2"]).toBeDefined();
    expect(extra.anims["appear.1"]).toBeDefined();
    expect(extra.cell).toEqual(base.cell);
    expect(h.engine.bakeParts).toEqual({ base: 1, extra: 1, wait: 0 });
  });

  it("draws the slime's variant number and turns the idle variant at the seeded turn", async () => {
    const { run, draw } = await ready([2000, 4000]);
    run(100);
    const first = draw("s:s1");
    expect(first.anim).toBe("idle");
    const variant = first.variant;
    let turnedAt = -1;
    for (let t = 0; t < 4100 && turnedAt < 0; t += 16) {
      run(16);
      if (draw("s:s1").variant !== variant) turnedAt = t;
    }
    expect(turnedAt).toBeGreaterThanOrEqual(1900);
    expect([1, 2]).toContain(draw("s:s1").variant);
  });

  it("draws the arrival of a slime added on a live roster, opaque, when the extra atlas is ready", async () => {
    const { h, run, draw } = await ready(undefined, true);
    run(100);
    h.set({ projects, sessions: [session("s1", "a"), session("s2", "a")], subagents: [] });
    run(32);
    const d = draw("s:s2");
    expect(d.anim).toBe("appear");
    expect(d.alpha).toBe(1);
    run(3300);
    expect(draw("s:s2").anim).toBe("idle");
  });

  it("spreads one atlas over several idle slots when a slot's time is used up", async () => {
    let clock = 0;
    const h = setup({ projects, sessions: [session("s1", "a")] }, undefined, {
      // Every look at the clock costs 5 ms: a slot ends after a few rows.
      perf: () => (clock += 5),
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    expect(h.renderer.atlases.size).toBe(0);
    let slots = 1;
    while (h.renderer.atlases.size === 0 && slots < 200) {
      h.runIdle();
      slots++;
    }
    expect(slots).toBeGreaterThan(3);
    expect(h.renderer.atlases.size).toBe(1);
    expect(h.engine.bakeMs.length).toBe(slots);
  });

  it("drops a half-baked atlas at the next slot when nothing wants it any more", async () => {
    let clock = 0;
    const h = setup({ projects, sessions: [session("s1", "a")] }, undefined, {
      perf: () => (clock += 5),
    });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    expect(h.renderer.atlases.size).toBe(0);
    h.set({ projects, sessions: [], subagents: [] });
    // The session's `end` plays out, then its slime leaves and nothing wants the atlas.
    h.frame(16);
    h.frame(10_000);
    h.runIdle();
    expect(h.pendingIdle()).toBe(0);
    expect(h.renderer.atlases.size).toBe(0);
    expect(h.engine.bakeParts).toEqual({ base: 0, extra: 0, wait: 0 });
  });
});

describe("lift variants (E05 story 5)", () => {
  it("one lift variant per gesture for lift-in, lift and land, and more than one over several", async () => {
    const projects = [project("a", "#E5484D")];
    const h = setup({ projects, sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    h.runIdle();
    h.frame(0);
    let t = 0;
    const run = (ms: number) => {
      const end = t + ms;
      while (t < end) {
        t += 16;
        h.frame(t);
      }
    };
    const draw = () => h.renderer.draws.at(-1)?.find((d) => d.id === "s:s1") as SlimeDraw;
    h.settings.set({ moveSpeed: 0 });
    h.renderer.hitId = "s:s1";
    const chosen = new Set<number>();
    for (let g = 0; g < 10; g++) {
      const p = { x: draw().x * 3, y: draw().y * 3 - 20 };
      h.engine.pointerDown(p.x, p.y, t);
      h.engine.pointerMove(p.x + 10, p.y, t + 20);
      h.engine.pointerMove(p.x + 40, p.y - 30, t + 40);
      const seen: Record<string, Set<number>> = {};
      const note = () => {
        const d = draw();
        const set = seen[d.anim] ?? new Set<number>();
        set.add(d.variant);
        seen[d.anim] = set;
      };
      for (let i = 0; i < 50; i++) {
        run(16);
        note();
      }
      h.engine.pointerUp(p.x + 40, p.y - 30, t);
      for (let i = 0; i < 40; i++) {
        run(16);
        note();
      }
      for (const anim of ["lift-in", "lift", "land"]) {
        expect(seen[anim]?.size, `${g} ${anim}`).toBe(1);
      }
      const v = [...(seen["lift-in"] as Set<number>)][0] as number;
      expect([...(seen.lift as Set<number>)]).toEqual([v]);
      expect([...(seen.land as Set<number>)]).toEqual([v]);
      chosen.add(v);
      run(1500);
      // The gesture asked for the extra part; it bakes in an idle slot, later gestures vary.
      h.runIdle();
    }
    expect(chosen.size).toBeGreaterThan(1);
  });
});

describe("the bulb's exit (FB-92)", () => {
  const projects = [project("a", "#E5484D")];
  // The id `a` draws `think` variant 2 on its first entry (the bulb), `b` the cloud.
  const working = (id = "a"): Session => ({ ...session(id, "a"), state: "working" }) as Session;
  const base = atlasKey(0, "#E5484D");
  const drain = (h: ReturnType<typeof setup>, n = 12) => {
    for (let k = 0; k < n; k++) h.runIdle();
  };
  const last = (h: ReturnType<typeof setup>): SlimeDraw =>
    (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;

  async function bulb(sel = false) {
    const h = setup({ projects, sessions: [working()] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    if (sel) h.engine.select({ sessionId: "a", agentId: null });
    drain(h);
    let t = 0;
    const run = (ms: number) => {
      const end = t + ms;
      while (t < end) {
        t += 16;
        h.frame(t);
      }
    };
    run(3000);
    return { h, run };
  }

  it("bakes think-out in the extra part with think.2 and draws it once, holding the last frame, then the next status", async () => {
    const { h, run } = await bulb();
    const extra = h.renderer.atlases.get(`${base}|x`) as BakedAtlas;
    expect(Object.keys(extra.anims)).toContain("think-out.1");
    expect(Object.keys(extra.anims)).toContain("think.2");
    expect(Object.keys(h.renderer.atlases.get(base)?.anims ?? {})).not.toContain("think-out.1");
    expect(last(h)).toMatchObject({ anim: "think", variant: 2 });
    h.set({ projects, sessions: [session("a", "a")] });
    run(100);
    expect(last(h)).toMatchObject({ anim: "think-out", variant: 1, frame: 0 });
    run(500);
    const mid = last(h);
    expect(mid.anim).toBe("think-out");
    expect(mid.frame).toBeGreaterThan(0);
    run(300);
    expect(last(h).anim).toBe("think-out");
    expect(last(h).frame).toBe(4);
    run(200);
    expect(last(h).anim).toBe("idle");
  });

  it("keeps the selection glow and the plain atlas fallback while the exit plays", async () => {
    const { h, run } = await bulb(true);
    expect(h.renderer.atlases.has(`${base}|sel|x`)).toBe(true);
    h.set({ projects, sessions: [session("a", "a")] });
    run(100);
    expect(last(h)).toMatchObject({ anim: "think-out", atlas: `${base}|sel`, glow: true });
  });

  it("plays no exit while the extra part is not baked: the next status shows by the plain rule", async () => {
    const h = setup({ projects, sessions: [working()] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    h.runIdle(); // the base only
    let t = 0;
    while (t < 3000) {
      t += 16;
      h.frame(t);
    }
    expect(h.renderer.atlases.has(`${base}|x`)).toBe(false);
    h.set({ projects, sessions: [session("a", "a")] });
    h.frame(t + 16);
    expect(last(h).anim).toBe("idle");
  });
});

describe("waiting takes (FB-54 part 2)", () => {
  const projects = [project("a", "#E5484D")];
  const waiting = (kind: string): Session =>
    ({
      sessionId: "s1",
      projectId: "a",
      state: "idle",
      activity: { kind: "waiting_background" },
      backgroundTasks: [
        { id: "t1", kind, description: "", since: "2026-12-12T10:00:00.000Z", wakeAt: null },
      ],
    }) as unknown as Session;
  const base = atlasKey(0, "#E5484D");

  it("bakes the wait part last and only for an atlas a waiting slime draws from", async () => {
    const h = setup({ projects, sessions: [waiting("shell")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    h.runIdle();
    expect(h.renderer.atlases.has(base)).toBe(true);
    expect(h.renderer.atlases.has(`${base}|w`)).toBe(false);
    // Until the wait part is baked the slime stands idle, never blinks out.
    h.frame(16);
    const early = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(early.anim).toBe("idle");
    h.runIdle();
    expect(h.renderer.atlases.has(`${base}|x`)).toBe(true);
    expect(h.renderer.atlases.has(`${base}|w`)).toBe(false);
    h.runIdle();
    const wait = h.renderer.atlases.get(`${base}|w`) as BakedAtlas;
    expect(Object.keys(wait.anims).sort()).toEqual([
      "wait-monitor-in.1",
      "wait-monitor-out.1",
      "wait-monitor-user.1",
      "wait-monitor.1",
      "wait-shell.1",
      "wait-shell.2",
      "wait-shell.3",
      "wait-shell.4",
      "wait-wakeup-in.1",
      "wait-wakeup-out.1",
      "wait-wakeup.1",
      "wait-watch-look.1",
    ]);
    expect(wait.cell).toEqual((h.renderer.atlases.get(base) as BakedAtlas).cell);
    expect(h.engine.bakeParts).toEqual({ base: 1, extra: 1, wait: 1 });
    h.frame(32);
    const d = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(d.anim).toBe("wait-shell");
    expect(d.variant).toBeGreaterThanOrEqual(1);
    expect(d.variant).toBeLessThanOrEqual(4);
  });

  it("draws the spyglass entry once the wait part is ready, then drops the part when the status ends", async () => {
    const h = setup({ projects, sessions: [{ ...session("s1", "a"), state: "working" }] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    h.runIdle();
    h.runIdle();
    let t = 0;
    const run = (ms: number) => {
      const end = t + ms;
      while (t < end) {
        t += 16;
        h.frame(t);
      }
    };
    run(3000);
    h.set({ projects, sessions: [waiting("monitor")] });
    // The roster maps to a wait: its wait part is queued before the slime shows it.
    h.runIdle();
    expect(h.renderer.atlases.has(`${base}|w`)).toBe(true);
    run(2200);
    const d = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(["wait-monitor-in", "wait-monitor"]).toContain(d.anim);
    h.set({ projects, sessions: [{ ...session("s1", "a"), state: "working" }] });
    run(3000);
    const after = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(after.anim).not.toMatch(/^wait/);
    // The unused wait part is kept for the eviction grace, then dropped (FB-46 S3).
    expect(h.renderer.dropped).not.toContain(`${base}|w`);
    run(ATLAS_EVICT_MS + 6000);
    expect(h.renderer.dropped).toContain(`${base}|w`);
  });

  const drain = (h: ReturnType<typeof setup>, n = 12) => {
    for (let k = 0; k < n; k++) h.runIdle();
  };

  it("a selected waiting slime draws the wait frame from the plain atlas until its sel wait part is baked", async () => {
    const h = setup({ projects, sessions: [waiting("shell")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    drain(h, 3);
    expect(h.renderer.atlases.has(`${base}|w`)).toBe(true);
    h.engine.select({ sessionId: "s1", agentId: null });
    h.runIdle(); // the sel base only
    h.frame(40);
    const d = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(h.renderer.atlases.has(`${base}|sel`)).toBe(true);
    expect(h.renderer.atlases.has(`${base}|sel|w`)).toBe(false);
    expect(d.anim).toBe("wait-shell");
    expect(d.atlas).toBe(base);
    drain(h);
    h.frame(80);
    const e = (h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw;
    expect(e.atlas).toBe(`${base}|sel`);
    expect(e.anim).toBe("wait-shell");
  });

  it("keeps the wait part of the shown atlas through a translucency change", async () => {
    const h = setup({ projects, sessions: [waiting("shell")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    drain(h, 3);
    h.settings.set({ translucency: 40 });
    h.frame(40);
    expect(h.renderer.dropped).not.toContain(`${base}|w`);
    expect(((h.renderer.draws.at(-1) as SlimeDraw[])[0] as SlimeDraw).anim).toBe("wait-shell");
  });

  it("drops a queued wait bake when the wait ends, and follows a swap of waiting slimes", async () => {
    const working = { ...session("s1", "a"), state: "working" } as Session;
    const h = setup({ projects, sessions: [working] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    drain(h, 2);
    h.set({ projects, sessions: [waiting("shell")] });
    expect(h.engine.bakeParts.wait).toBe(0);
    // The wait ends before the queued bake ran: it never bakes.
    h.set({ projects, sessions: [working] });
    h.frame(100);
    drain(h);
    expect(h.engine.bakeParts.wait).toBe(0);
    expect(h.renderer.atlases.has(`${base}|w`)).toBe(false);
  });
});

describe("asleep slimes gather (FB-58)", () => {
  const projects = [project("a", "#E5484D")];
  const row = (id: string, state: string, unseen = false) =>
    ({
      sessionId: id,
      projectId: "a",
      state,
      unseenTurnEndAt: unseen ? "2026-12-14T00:00:00.000Z" : null,
    }) as unknown as Session;
  const drawOf = (h: ReturnType<typeof setup>, id: string): SlimeDraw | undefined =>
    (h.renderer.draws.at(-1) as SlimeDraw[]).find((d) => d.id === id);

  async function sleepers() {
    const h = setup({ projects, sessions: [row("s1", "idle"), row("s2", "idle", true)] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.frame(0);
    for (let i = 0; i < 6; i++) h.runIdle();
    h.frame(5000);
    h.set({ projects, sessions: [row("s1", "asleep"), row("s2", "asleep", true)], phase: "live" });
    return h;
  }

  it("draws the walk row while a sleeper walks to the pile, then the sleep row from arrival", async () => {
    const h = await sleepers();
    let t = 5000;
    let walked = 0;
    for (let i = 0; i < 1500; i++) {
      t += 16;
      h.frame(t);
      const d = drawOf(h, "s:s2");
      if (d?.anim.startsWith("walk-")) walked++;
    }
    expect(walked).toBeGreaterThan(10);
    const first = drawOf(h, "s:s1") as SlimeDraw;
    const second = drawOf(h, "s:s2") as SlimeDraw;
    expect(first.anim).toBe("sleep");
    expect(second.anim).toBe("sleep");
    const gap = Math.hypot(first.x - second.x, first.y - second.y);
    expect(gap).toBeGreaterThan(16);
    expect(gap).toBeLessThan(21);
    // The unseen dot stands over the sleeper where it rests.
    const dot = (h.renderer.draws.at(-1) as SlimeDraw[]).find((d) => d.id === "d:s2");
    if (dot !== undefined) {
      expect(dot.x).toBeCloseTo(second.x);
      expect(dot.y).toBeCloseTo(second.y);
    }
  });

  /** Frames of 16 ms from `from`, collecting the rows `id` is drawn with. */
  function play(h: ReturnType<typeof setup>, id: string, from: number, ms: number) {
    const rows: string[] = [];
    for (let t = from + 16; t <= from + ms; t += 16) {
      h.frame(t);
      h.runIdle();
      const anim = drawOf(h, id)?.anim ?? "";
      if (rows.at(-1) !== anim) rows.push(anim);
    }
    return rows;
  }

  it("a carried sleeper lands, yawns, walks back and sleeps (FB-122)", async () => {
    for (const reduced of [false, true]) {
      const h = await sleepers();
      h.engine.setReducedMotion(reduced);
      play(h, "s:s2", 5000, 30_000);
      const home = drawOf(h, "s:s2") as SlimeDraw;
      const k = createSettingsStore().get();
      expect(k.moveSpeed).toBeGreaterThan(0);
      const at = h.engine.screenPoint("s:s2") as { x: number; y: number };
      const ground = h.engine.groundPoint("s:s2") as { x: number; y: number };
      const y = (at.y + ground.y) / 2;
      h.renderer.hitId = "s:s2";
      h.engine.pointerDown(at.x, y, h.now());
      h.engine.pointerMove(at.x + 10, y, h.now() + 20);
      h.engine.pointerMove(at.x + 240, y + 150, h.now() + 40);
      play(h, "s:s2", 35_000, 1000);
      h.engine.pointerUp(at.x + 240, y + 150, h.now());
      const rows = play(h, "s:s2", 36_000, 30_000);
      const land = rows.indexOf("land");
      const yawn = rows.indexOf("yawn");
      expect(land).toBeGreaterThanOrEqual(0);
      expect(yawn).toBeGreaterThan(land);
      expect(rows.some((r) => r.startsWith("walk-"))).toBe(!reduced);
      expect(rows.at(-1)).toBe("sleep");
      const end = drawOf(h, "s:s2") as SlimeDraw;
      expect(end.x).toBeCloseTo(home.x);
      expect(end.y).toBeCloseTo(home.y);
    }
  });

  it("an opened and closed sleeper yawns in place after its awake time (FB-122)", async () => {
    const h = await sleepers();
    play(h, "s:s2", 5000, 30_000);
    h.engine.select({ sessionId: "s2", agentId: null });
    play(h, "s:s2", 35_000, 1000);
    h.engine.select(null);
    const rows = play(h, "s:s2", 36_000, 40_000);
    expect(rows.filter((r) => r === "yawn")).toHaveLength(1);
    expect(rows.some((r) => r.startsWith("walk-"))).toBe(false);
    expect(rows.at(-1)).toBe("sleep");
  });

  it("a frozen meadow does not step the trip; thawing re-snaps the pile once", async () => {
    const h = await sleepers();
    let t = 5000;
    for (let i = 0; i < 20; i++) {
      t += 16;
      h.frame(t);
    }
    const before = drawOf(h, "s:s2") as SlimeDraw;
    h.engine.setFrozen(true);
    for (let i = 0; i < 20; i++) {
      t += 16;
      h.frame(t);
    }
    expect(drawOf(h, "s:s2")).toBe(before);
    h.engine.resize({ w: 700, h: 600, dpr: 1 });
    h.engine.setFrozen(false);
    for (let i = 0; i < 1500; i++) {
      t += 16;
      h.frame(t);
    }
    const a = drawOf(h, "s:s1") as SlimeDraw;
    const b = drawOf(h, "s:s2") as SlimeDraw;
    expect(a.anim).toBe("sleep");
    expect(b.anim).toBe("sleep");
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(21);
  });
});
