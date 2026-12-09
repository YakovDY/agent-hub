import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import type { BakedAtlas } from "./art/bake.ts";
import { atlasKey, MeadowEngine, type RosterSource } from "./engine.ts";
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
  }
  dropAtlas(key: string) {
    this.dropped.push(key);
    this.atlases.delete(key);
  }
  draw(frame: readonly SlimeDraw[], field: FieldDraw) {
    this.draws.push([...frame]);
    this.fields.push(field);
  }
  hit() {
    return null;
  }
  resize() {}
  destroy() {
    this.destroyed = true;
  }
}

function setup(
  initial: { projects: Project[]; sessions: Session[]; phase?: string },
  onSummary?: (c: SummaryCounts) => void,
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
    onSummary,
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
  return { engine, renderer, set, frame, runIdle, settings, pendingIdle: () => idle.length };
}

const project = (id: string, color: string): Project =>
  ({ projectId: id, name: id, color, active: true }) as unknown as Project;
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
    expect(
      drawn.every((d) => d.anim === "idle" && !d.glow && d.shadow === null && d.lift === 0),
    ).toBe(true);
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
    expect(h.renderer.dropped).toContain(atlasKey("#E5484D"));
    h.runIdle();
    h.frame(3);
    expect((h.renderer.draws.at(-1) as SlimeDraw[])[0]?.atlas).toBe(atlasKey("#0090FF"));
    h.set({ projects: [project("a", "#0090FF")], sessions: [] });
    h.frame(4);
    expect(h.renderer.draws.at(-1)).toEqual([]);
  });

  it("re-bakes every atlas when translucency changes", async () => {
    const h = setup({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] });
    await h.engine.start({} as HTMLCanvasElement, size);
    h.runIdle();
    const before = h.renderer.atlases.get(atlasKey("#E5484D"));
    h.settings.set({ translucency: 40 });
    // The old atlas stays until the new one is baked, then it is swapped in.
    expect(h.renderer.atlases.get(atlasKey("#E5484D"))).toBe(before);
    h.runIdle();
    expect(h.renderer.atlases.get(atlasKey("#E5484D"))?.rgba).not.toEqual(before?.rgba);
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
