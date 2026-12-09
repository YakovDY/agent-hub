import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { FrameLoop, type LoopDocument, MAX_STEPS, STEP } from "./frame-loop.ts";
import { hitTest } from "./hit.ts";
import { chooseScale, computeLayout, homeIn, INSET } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import { FALLBACK_COLOR, Scene, slimeId } from "./scene.ts";
import { createSettingsStore, DEFAULT_SETTINGS, SETTING_FIELDS } from "./settings.ts";

const project = (id: string, color: string, active = true, name = id): Project =>
  ({ projectId: id, name, color, active }) as unknown as Project;
const session = (id: string, projectId: string, state = "idle"): Session =>
  ({ sessionId: id, projectId, state }) as unknown as Session;

describe("prng", () => {
  it("hashes and generates deterministically", () => {
    expect(fnv1a("abc")).toBe(fnv1a("abc"));
    expect(fnv1a("abc")).not.toBe(fnv1a("abd"));
    const a = mulberry32(5);
    const b = mulberry32(5);
    const xs = [a(), a(), a()];
    expect(xs).toEqual([b(), b(), b()]);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe("settings (AD-94)", () => {
  it("holds finite numbers with min, max, step and defaults, animSpeed instead of animFps", () => {
    expect(Object.keys(SETTING_FIELDS)).toContain("animSpeed");
    expect(Object.keys(SETTING_FIELDS)).not.toContain("animFps");
    for (const f of Object.values(SETTING_FIELDS)) {
      expect(f.min).toBeLessThanOrEqual(f.default);
      expect(f.default).toBeLessThanOrEqual(f.max);
      expect(f.step).toBeGreaterThan(0);
    }
    expect(DEFAULT_SETTINGS).toMatchObject({ slimeScale: 3, translucency: 10, sidebarWidth: 440 });
  });

  it("rejects out-of-range values and notifies listeners in memory", () => {
    const store = createSettingsStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.set({ translucency: 20 });
    expect(store.get().translucency).toBe(20);
    expect(() => store.set({ translucency: 99 })).toThrow();
    expect(() => store.set({ slimeScale: Number.NaN })).toThrow();
    off();
    store.set({ translucency: 30 });
    expect(calls).toBe(1);
  });
});

describe("scene (R2)", () => {
  it("keeps exactly the non-ended sessions of active projects in the project's colour", () => {
    const scene = new Scene();
    const projects = [project("a", "#E5484D"), project("b", "#46A758", false)];
    const ids = () => [...scene.slimes.keys()].sort();

    // First snapshot, including an ended session and one of an inactive project.
    expect(
      scene.apply(
        {
          projects,
          sessions: [
            session("s1", "a"),
            session("s2", "a", "ended"),
            session("s3", "b"),
            session("s4", "a", "working"),
          ],
        },
        0,
      ),
    ).toBe(true);
    expect(ids()).toEqual([slimeId("s1"), slimeId("s4")]);
    expect(scene.slimes.get(slimeId("s1"))?.color).toBe("#E5484D");

    // A state change that keeps the slime is not a scene change.
    expect(
      scene.apply({ projects, sessions: [session("s1", "a", "waiting"), session("s4", "a")] }, 10),
    ).toBe(false);

    // Observed end, removal: gone at once (the end animation arrives with S1b).
    scene.apply({ projects, sessions: [session("s1", "a", "ended"), session("s4", "a")] }, 20);
    expect(ids()).toEqual([slimeId("s4")]);
    scene.apply({ projects, sessions: [] }, 30);
    expect(ids()).toEqual([]);

    // Inactive then active again: leaves at once, returns when active.
    const live = [session("s5", "a"), session("s6", "b")];
    scene.apply(
      { projects: [project("a", "#E5484D", false), project("b", "#1", true)], sessions: live },
      40,
    );
    expect(ids()).toEqual([slimeId("s6")]);
    scene.apply({ projects: [project("a", "#E5484D"), project("b", "#1")], sessions: live }, 50);
    expect(ids()).toEqual([slimeId("s5"), slimeId("s6")]);
  });

  it("follows a project colour change and falls back for an unknown project", () => {
    const scene = new Scene();
    scene.apply(
      { projects: [project("a", "#E5484D")], sessions: [session("s1", "a"), session("s2", "zz")] },
      0,
    );
    expect(scene.slimes.get(slimeId("s2"))?.color).toBe(FALLBACK_COLOR);
    expect(
      scene.apply(
        {
          projects: [project("a", "#0090FF")],
          sessions: [session("s1", "a"), session("s2", "zz")],
        },
        1,
      ),
    ).toBe(true);
    expect(scene.slimes.get(slimeId("s1"))?.color).toBe("#0090FF");
  });

  it("a fresh slime remembers when it appeared", () => {
    const scene = new Scene();
    scene.apply({ projects: [project("a", "#E5484D")], sessions: [session("s1", "a")] }, 123);
    expect(scene.slimes.get(slimeId("s1"))?.bornAt).toBe(123);
  });
});

describe("layout (AD-88)", () => {
  const counts = (...n: number[]) =>
    n.map((count, i) => ({ projectId: `p${i}`, name: `p${i}`, count }));

  it("picks the largest integer scale at <= 35% coverage, never below 1", () => {
    expect(chooseScale(10, 1600, 1000, 3)).toBe(3);
    expect(chooseScale(500, 1600, 1000, 3)).toBe(1);
    expect(chooseScale(500, 1600, 1000, 6)).toBeLessThanOrEqual(2);
    expect(chooseScale(0, 100, 100, 1)).toBe(1);
  });

  it("gives every project a region inside the field, in name order, row by row", () => {
    const layout = computeLayout(counts(5, 5, 5, 5), 1600, 1000, 1);
    expect(layout.scale).toBe(1);
    expect(layout.regions.size).toBe(4);
    for (const r of layout.regions.values()) {
      expect(r.x).toBeGreaterThanOrEqual(INSET.x);
      expect(r.x + r.w).toBeLessThanOrEqual(layout.width);
      expect(r.y + r.h).toBeLessThanOrEqual(layout.height);
    }
    const p0 = layout.regions.get("p0");
    const p1 = layout.regions.get("p1");
    const p2 = layout.regions.get("p2");
    expect(p0 && p1 && p2 && p1.x > p0.x && p2.y > p0.y).toBe(true);
    expect(computeLayout(counts(5, 5, 5, 5), 1600, 1000, 1)).toEqual(layout);
  });

  it("makes a bigger project a bigger region and handles no projects", () => {
    const layout = computeLayout(counts(1, 20), 1600, 1000, 1);
    const small = layout.regions.get("p0");
    const big = layout.regions.get("p1");
    expect(small && big && big.w * big.h > small.w * small.h).toBe(true);
    expect(computeLayout([], 100, 100, 3).regions.size).toBe(0);
  });

  it("homes are stable per session id and stay inside the region", () => {
    const region = { x: 10, y: 20, w: 100, h: 50 };
    const a = homeIn(region, "session-1");
    expect(homeIn(region, "session-1")).toEqual(a);
    expect(homeIn(region, "session-2")).not.toEqual(a);
    expect(a.x).toBeGreaterThanOrEqual(10);
    expect(a.x).toBeLessThanOrEqual(110);
    expect(a.y).toBeGreaterThanOrEqual(20);
    expect(a.y).toBeLessThanOrEqual(70);
  });
});

describe("hit test", () => {
  it("returns the top-most (highest z) box under the point", () => {
    const boxes = [
      { id: "a", x: 0, y: 0, w: 10, h: 10, z: 1 },
      { id: "b", x: 5, y: 5, w: 10, h: 10, z: 2 },
    ];
    expect(hitTest(boxes, 6, 6)).toBe("b");
    expect(hitTest(boxes, 1, 1)).toBe("a");
    expect(hitTest(boxes, 50, 50)).toBeNull();
  });
});

describe("frame loop (AD-95)", () => {
  function setup() {
    const listeners: Array<() => void> = [];
    const doc: LoopDocument & { hidden: boolean } = {
      hidden: false,
      addEventListener: (_: string, l: () => void) => listeners.push(l),
      removeEventListener: (_: string, l: () => void) => listeners.splice(listeners.indexOf(l), 1),
    };
    let pending: ((t: number) => void) | null = null;
    let steps = 0;
    let renders = 0;
    const loop = new FrameLoop({
      raf: (cb) => {
        pending = cb;
        return 1;
      },
      caf: () => {
        pending = null;
      },
      doc,
      step: () => steps++,
      render: () => renders++,
    });
    const frame = (t: number) => {
      const cb = pending;
      pending = null;
      cb?.(t);
    };
    return {
      loop,
      doc,
      listeners,
      frame,
      scheduled: () => pending !== null,
      counts: () => ({ steps, renders }),
    };
  }

  it("steps fixed 1/60 s, at most 4 per frame, and renders once per frame", () => {
    const h = setup();
    h.loop.start();
    h.frame(0);
    h.frame(1000 * STEP * 2 + 1);
    expect(h.counts()).toEqual({ steps: 2, renders: 2 });
    h.frame(100_000);
    expect(h.counts().steps).toBe(2 + MAX_STEPS);
    h.loop.stop();
  });

  it("schedules no frame while hidden and resumes on visibilitychange", () => {
    const h = setup();
    h.doc.hidden = true;
    h.loop.start();
    expect(h.scheduled()).toBe(false);
    h.doc.hidden = false;
    for (const l of h.listeners) l();
    expect(h.scheduled()).toBe(true);
    h.frame(0);
    h.doc.hidden = true;
    for (const l of h.listeners) l();
    expect(h.scheduled()).toBe(false);
    h.loop.stop();
    expect(h.listeners).toHaveLength(0);
  });
});
