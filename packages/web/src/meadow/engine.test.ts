import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import type { BakedAtlas } from "./art/bake.ts";
import { atlasKey, MeadowEngine, type RosterSource } from "./engine.ts";
import { createSettingsStore } from "./model/settings.ts";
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

function setup(initial: { projects: Project[]; sessions: Session[] }) {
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
