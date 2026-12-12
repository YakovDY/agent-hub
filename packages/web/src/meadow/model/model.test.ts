import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ANIM_ORDER, type MainAnim } from "../art/frames.ts";
import { VARIANTS } from "../art/variants.ts";
import { endDurationMs, frameAt, playMs, type SlimeAnim } from "./anim.ts";
import { FrameLoop, type LoopDocument, MAX_STEPS, STEP } from "./frame-loop.ts";
import { hitTest } from "./hit.ts";
import { chooseScale, computeLayout, homeIn, INSET } from "./layout.ts";
import { Motion } from "./motion.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import { FALLBACK_COLOR, Scene, slimeId } from "./scene.ts";
import { createSettingsStore, DEFAULT_SETTINGS, SETTING_FIELDS } from "./settings.ts";
import { applyRaw, type Smooth, tickSmooth } from "./smoothing.ts";
import { mapStatus } from "./status-map.ts";
import { sameCounts, summarise } from "./summary.ts";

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

  it("clamps out-of-range values and notifies listeners in memory", () => {
    const store = createSettingsStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.set({ translucency: 20 });
    expect(store.get().translucency).toBe(20);
    store.set({ translucency: 99 });
    expect(store.get().translucency).toBe(60);
    store.set({ slimeScale: Number.NaN });
    expect(store.get().slimeScale).toBe(3);
    calls -= 2;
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

    // Observed end: plays `end` once (8 frames at 6 fps), then leaves; removal is at once.
    scene.apply({ projects, sessions: [session("s1", "a", "ended"), session("s4", "a")] }, 20);
    expect(ids()).toEqual([slimeId("s1"), slimeId("s4")]);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("end");
    // The end variant is drawn on entry (three variants of 1.14 to 1.33 s): leave at its own play.
    const endMs = playMs("end", 1, false, scene.slimes.get(slimeId("s1"))?.variant);
    expect(scene.tick(20 + endMs - 1, 2000, 1)).toBe(false);
    expect(scene.tick(20 + endMs, 2000, 1)).toBe(true);
    expect(ids()).toEqual([slimeId("s4")]);
    // Without a phase the roster counts as live: a removal is observed and plays `end` (FB-30).
    scene.apply({ projects, sessions: [] }, 30);
    expect(scene.slimes.get(slimeId("s4"))).toMatchObject({ anim: "end", leaving: true });
    expect(scene.tick(30 + 1334, 2000, 1)).toBe(true);
    expect(ids()).toEqual([]);

    // Inactive then active again: it plays `end` first, then leaves; returns when active.
    const live = [session("s5", "a"), session("s6", "b")];
    scene.apply({ projects: [project("a", "#E5484D"), project("b", "#1")], sessions: live }, 35);
    scene.apply(
      { projects: [project("a", "#E5484D", false), project("b", "#1", true)], sessions: live },
      40,
    );
    expect(scene.slimes.get(slimeId("s5"))?.anim).toBe("end");
    expect(scene.tick(40 + 1334, 2000, 1)).toBe(true);
    expect(ids()).toEqual([slimeId("s6")]);
    scene.apply({ projects: [project("a", "#E5484D"), project("b", "#1")], sessions: live }, 2000);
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

  it("gives every project the whole field (FB-31), inside the insets", () => {
    const layout = computeLayout(counts(5, 5, 5, 5), 1600, 1000, 1);
    expect(layout.scale).toBe(1);
    expect(layout.regions.size).toBe(4);
    const field = layout.regions.get("p0");
    for (const r of layout.regions.values()) {
      expect(r).toEqual(field);
      expect(r.x).toBe(INSET.x);
      expect(r.y).toBe(INSET.top);
      expect(r.x + r.w).toBeLessThanOrEqual(layout.width);
      expect(r.y + r.h).toBeLessThanOrEqual(layout.height);
    }
    expect(computeLayout(counts(5, 5, 5, 5), 1600, 1000, 1)).toEqual(layout);
  });

  it("a big project does not shrink the others' room, and no projects gives no regions", () => {
    const layout = computeLayout(counts(1, 40), 1600, 1000, 1);
    const small = layout.regions.get("p0");
    const big = layout.regions.get("p1");
    expect(small).toEqual(big);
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

const withState = (id: string, projectId: string, state: string, kind?: string, alert?: string) =>
  ({
    sessionId: id,
    projectId,
    state,
    activity: kind ? { kind } : undefined,
    alert: alert ?? null,
  }) as unknown as Session;

describe("status map (R3, AD-86)", () => {
  const states = ["working", "waiting", "idle", "asleep", "ended"];
  const kinds = [
    undefined,
    "thinking",
    "writing",
    "searching",
    "running",
    "calling_user",
    "idle",
    "sleeping",
    "waiting_background",
    "something-new",
  ];

  it("maps every state x kind x alert to exactly one of the eleven animations, each >= 5 frames", () => {
    for (const state of states) {
      for (const kind of kinds) {
        for (const alert of [undefined, "turn_error", "other"]) {
          const anim = mapStatus(withState("s", "p", state, kind, alert));
          expect(ANIM_ORDER).toContain(anim);
          expect(VARIANTS[anim as keyof typeof VARIANTS][0]?.count).toBeGreaterThanOrEqual(5);
        }
      }
    }
    // A main slime is never `stuck` (the art stays for subagents only).
    expect(ANIM_ORDER).toHaveLength(11);
  });

  it("follows the first-match table", () => {
    const m = (state: string, kind?: string, alert?: string) =>
      mapStatus(withState("s", "p", state, kind, alert));
    expect(m("ended", "thinking")).toBe("end");
    expect(m("waiting")).toBe("call");
    expect(m("working", "calling_user")).toBe("call");
    expect(m("asleep")).toBe("sleep");
    expect(m("working", "sleeping")).toBe("sleep");
    expect(m("idle", "searching")).toBe("idle");
    // FB-54: only an idle session with background work shows a wait animation (a list-less one
    // falls to the shell pool; the kind picks are tested below).
    expect(m("idle", "waiting_background")).toBe("wait-shell");
    expect(m("working", "waiting_background")).toBe("think");
    expect(m("asleep", "waiting_background")).toBe("sleep");
    expect(m("working", "thinking")).toBe("think");
    expect(m("working", "writing")).toBe("write");
    expect(m("working", "searching")).toBe("search");
    expect(m("working", "running")).toBe("run");
    expect(m("working", "idle")).toBe("think");
    expect(m("working")).toBe("think");
    expect(m("something-new", "writing")).toBe("idle");
  });

  it("picks the wait animation by the newest background task's kind (FB-54 part 2)", () => {
    const wait = (tasks?: Array<{ kind: string; since: string }>) =>
      mapStatus({
        state: "idle",
        activity: { kind: "waiting_background" },
        backgroundTasks: tasks,
      });
    const t = (kind: string, since: string) => ({ kind, since });
    const old = "2026-12-12T10:00:00.000Z";
    const mid = "2026-12-12T10:05:00.000Z";
    const late = "2026-12-12T10:10:00.000Z";
    expect(wait([t("shell", old)])).toBe("wait-shell");
    expect(wait([t("monitor", old)])).toBe("wait-monitor");
    expect(wait([t("wakeup", old)])).toBe("wait-wakeup");
    // The newest task decides, whatever the list order.
    expect(wait([t("shell", old), t("wakeup", late)])).toBe("wait-wakeup");
    expect(wait([t("wakeup", late), t("shell", old)])).toBe("wait-wakeup");
    expect(wait([t("monitor", mid), t("shell", late), t("wakeup", old)])).toBe("wait-shell");
    // An unknown kind, an empty or an absent list fall to the shell pool.
    expect(wait([t("teleport", old)])).toBe("wait-shell");
    expect(wait([])).toBe("wait-shell");
    expect(wait(undefined)).toBe("wait-shell");
    // Only an idle waiting_background session reads the list.
    expect(
      mapStatus({
        state: "working",
        activity: { kind: "thinking" },
        backgroundTasks: [t("monitor", old)],
      }),
    ).toBe("think");
  });

  it("never shows stuck for a main slime, even after a turn error", () => {
    expect(mapStatus(withState("s", "p", "idle", "idle", "turn_error"))).toBe("idle");
    for (const state of states)
      for (const kind of kinds) {
        expect(mapStatus(withState("s", "p", state, kind, "turn_error"))).not.toBe("stuck");
      }
  });
});

describe("smoothing (R4, AD-87)", () => {
  const fresh = (anim: MainAnim = "idle", since = 0): Smooth => ({ anim, since, pending: null });

  it("shows at most one change per hold, the latest pending wins at the hold end", () => {
    const s = fresh();
    const shown: Array<[number, SlimeAnim]> = [];
    const seq: MainAnim[] = [
      "think",
      "write",
      "search",
      "run",
      "think",
      "write",
      "search",
      "run",
      "think",
      "write",
    ];
    seq.forEach((raw, k) => {
      const now = 100 + k * 100;
      const before = s.anim;
      applyRaw(s, raw, now, 2000);
      if (s.anim !== before) shown.push([now, s.anim]);
    });
    expect(shown).toEqual([]);
    expect(s.pending).toBe("write");
    expect(tickSmooth(s, 1999, 2000)).toBe(false);
    expect(tickSmooth(s, 2000, 2000)).toBe(true);
    expect(s).toEqual({ anim: "write", since: 2000, pending: null });
  });

  it("shows call and end at once and clears the pending one", () => {
    const s = fresh();
    applyRaw(s, "think", 100, 2000);
    expect(s.pending).toBe("think");
    expect(applyRaw(s, "call", 200, 2000)).toBe(true);
    expect(s).toEqual({ anim: "call", since: 200, pending: null });
    applyRaw(s, "idle", 300, 2000);
    expect(applyRaw(s, "end", 400, 2000)).toBe(true);
    expect(s.anim).toBe("end");
  });

  it("a change back to the shown animation drops the pending one; hold 0 never waits", () => {
    const s = fresh();
    applyRaw(s, "think", 100, 2000);
    applyRaw(s, "idle", 200, 2000);
    expect(s.pending).toBeNull();
    expect(applyRaw(s, "run", 300, 0)).toBe(true);
  });

  it("a scene smooths ten raw changes in one second while the roster holds each", () => {
    const scene = new Scene();
    const projects = [project("a", "#E5484D")];
    const kinds = ["thinking", "writing", "searching", "running"];
    scene.apply({ projects, sessions: [withState("s1", "a", "working", "thinking")] }, 0, 2000);
    const shown = new Set<string>();
    for (let k = 1; k <= 10; k++) {
      const kind = kinds[k % 4] as string;
      scene.apply({ projects, sessions: [withState("s1", "a", "working", kind)] }, k * 100, 2000);
      scene.tick(k * 100, 2000, 1);
      shown.add((scene.slimes.get(slimeId("s1")) as { anim: string }).anim);
    }
    expect([...shown]).toEqual(["think"]);
    // The latest raw change (the tenth) wins when the hold ends.
    scene.tick(2000, 2000, 1);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("search");
  });
});

describe("scene end handling (AD-86)", () => {
  const projects = [project("a", "#E5484D")];
  const live = (sessions: Session[], phase = "live") => ({ projects, sessions, phase });

  it("an end seen in the first snapshot or across a resync is never drawn", () => {
    const scene = new Scene();
    scene.apply(live([session("s1", "a", "ended")]), 0);
    expect(scene.slimes.size).toBe(0);
    scene.apply(live([session("s2", "a")]), 10);
    scene.apply(live([session("s2", "a")], "resyncing"), 20);
    scene.apply(live([session("s2", "a", "ended")]), 30);
    expect(scene.slimes.size).toBe(0);
  });

  it("an observed end keeps the slime playing end until it finishes; removal is at once", () => {
    const scene = new Scene();
    scene.apply(live([session("s1", "a"), session("s2", "a")]), 0);
    scene.apply(live([session("s1", "a", "ended"), session("s2", "a")]), 100);
    expect(scene.slimes.get(slimeId("s1"))).toMatchObject({
      anim: "end",
      leaving: true,
      since: 100,
    });
    scene.apply(live([session("s1", "a", "ended"), session("s2", "a")]), 200);
    expect(scene.slimes.get(slimeId("s1"))?.since).toBe(100);
    expect(scene.tick(100 + 1400, 2000, 1)).toBe(true);
    expect(scene.slimes.has(slimeId("s1"))).toBe(false);
    scene.apply(live([session("s1", "a", "ended")]), 400);
    expect(scene.slimes.has(slimeId("s1"))).toBe(false);
    // s2 left the roster: it plays end, then goes.
    expect(scene.slimes.get(slimeId("s2"))?.anim).toBe("end");
    scene.tick(400 + 1400, 2000, 1);
    expect(scene.slimes.size).toBe(0);
    // A removed session that is already playing end keeps playing it.
    scene.apply(live([session("s3", "a")]), 500);
    scene.apply(live([session("s3", "a", "ended")]), 600);
    scene.apply(live([]), 650);
    expect(scene.slimes.get(slimeId("s3"))).toMatchObject({ anim: "end", since: 600 });
    expect(scene.tick(600 + 1400, 2000, 1)).toBe(true);
    expect(scene.slimes.size).toBe(0);
  });

  it("a session removed from a live roster plays end; a resync or first snapshot removes at once (FB-30)", () => {
    const scene = new Scene();
    // First snapshot, then a removal event (sweep): the slime ends before it leaves.
    scene.apply(live([session("s1", "a"), session("s2", "a")], "loading"), 0);
    scene.apply(live([session("s1", "a"), session("s2", "a")]), 10);
    scene.apply(live([session("s2", "a")]), 100);
    expect(scene.slimes.get(slimeId("s1"))).toMatchObject({
      anim: "end",
      leaving: true,
      since: 100,
    });
    expect(scene.slimes.get(slimeId("s2"))?.leaving).toBe(false);
    scene.apply(live([session("s2", "a")]), 200);
    expect(scene.slimes.get(slimeId("s1"))?.since).toBe(100);
    expect(scene.tick(100 + 1400, 2000, 1)).toBe(true);
    expect(scene.slimes.has(slimeId("s1"))).toBe(false);
    // A resync: the snapshot drops s2 and the slime goes at once, no end.
    scene.apply(live([session("s2", "a")], "resyncing"), 300);
    scene.apply(live([], "live"), 310);
    expect(scene.slimes.size).toBe(0);
    // A removal while ending is still playing, then a resync: gone at once.
    scene.apply(live([session("s3", "a")]), 400);
    scene.apply(live([]), 410);
    expect(scene.slimes.get(slimeId("s3"))?.leaving).toBe(true);
    scene.apply(live([], "resyncing"), 420);
    expect(scene.slimes.size).toBe(0);
  });
});

describe("animation frames", () => {
  it("loops with the animation's fps scaled by animSpeed; end holds its last frame", () => {
    expect(frameAt("idle", 0, 1000, 1)).toBe(5);
    expect(frameAt("idle", 0, 1000, 2)).toBe(10 % 8);
    expect(frameAt("idle", 500, 100, 1)).toBe(0);
    expect(frameAt("end", 0, 100000, 1)).toBe(7);
    expect(endDurationMs(1)).toBeCloseTo((8 / 6) * 1000);
  });
});

describe("motion (AD-88)", () => {
  const at = (m: Motion, id: string) => {
    const p = m.position(id) as { x: number; y: number };
    return { x: p.x, y: p.y };
  };
  const regionLayout = (w = 400, h = 300) =>
    computeLayout([{ projectId: "a", name: "a", count: 2 }], w, h, 1);
  const slime = (id: string, anim: MainAnim = "idle") =>
    ({ id: `s:${id}`, sessionId: id, projectId: "a", anim }) as never;

  it("rests, then walks inside the region at moveSpeed, deterministically", () => {
    const run = () => {
      const m = new Motion();
      const layout = regionLayout();
      const slimes = [slime("x")];
      m.sync(slimes, layout);
      const start = at(m, "s:x");
      for (let i = 0; i < 60 * 20; i++) m.step(1 / 60, slimes, layout, 10);
      return { start, end: at(m, "s:x"), layout };
    };
    const a = run();
    const b = run();
    expect(a.end).toEqual(b.end);
    expect(a.end).not.toEqual(a.start);
    const region = a.layout.regions.get("a") as { x: number; y: number; w: number; h: number };
    expect(a.end.x).toBeGreaterThanOrEqual(region.x);
    expect(a.end.x).toBeLessThanOrEqual(region.x + region.w);
    expect(a.end.y).toBeGreaterThanOrEqual(region.y);
    expect(a.end.y).toBeLessThanOrEqual(region.y + region.h);
  });

  it("stands still in every animation but idle and search, and at moveSpeed 0 (FB-30)", () => {
    for (const [anim, speed] of [
      ["sleep", 10],
      ["call", 10],
      ["end", 10],
      ["think", 10],
      ["write", 10],
      ["run", 10],
      ["idle", 0],
      ["search", 0],
    ] as const) {
      const m = new Motion();
      const layout = regionLayout();
      const slimes = [slime("x", anim)];
      m.sync(slimes, layout);
      const start = at(m, "s:x");
      for (let i = 0; i < 60 * 30; i++) m.step(1 / 60, slimes, layout, speed);
      expect(at(m, "s:x")).toEqual(start);
    }
  });

  it("search hops about 20 art px between looks, and stays inside the region", () => {
    const m = new Motion();
    const layout = regionLayout(600, 400);
    const slimes = [slime("x", "search")];
    m.sync(slimes, layout);
    const region = layout.regions.get("a") as { x: number; y: number; w: number; h: number };
    let last = at(m, "s:x");
    let hops = 0;
    let still = 0;
    for (let i = 0; i < 60 * 60; i++) {
      m.step(1 / 60, slimes, layout, 10);
      const p = at(m, "s:x");
      expect(p.x).toBeGreaterThanOrEqual(region.x);
      expect(p.x).toBeLessThanOrEqual(region.x + region.w);
      expect(p.y).toBeGreaterThanOrEqual(region.y);
      expect(p.y).toBeLessThanOrEqual(region.y + region.h);
      // A hop moves only in the air: faster than the average, never more than a stride per step.
      expect(Math.hypot(p.x - last.x, p.y - last.y)).toBeLessThanOrEqual(0.6);
      if (p.x === last.x && p.y === last.y) still++;
      else if (still > 0) {
        hops++;
        still = 0;
      }
      last = p;
    }
    // Looks of 1.5-3 s with 2 s hops: well over five hops in a minute, never a long walk.
    expect(hops).toBeGreaterThan(5);
  });

  /** Runs one slime and records, per step, its walk view and how far it moved. */
  const record = (anim: MainAnim, seconds: number, speed = 10, id = "x") => {
    const m = new Motion();
    const layout = regionLayout(1200, 800);
    const slimes = [slime(id, anim)];
    m.sync(slimes, layout);
    const steps: Array<{ walk: ReturnType<Motion["walk"]>; moved: number; x: number; y: number }> =
      [];
    let last = at(m, `s:${id}`);
    for (let i = 0; i < 60 * seconds; i++) {
      m.step(1 / 60, slimes, layout, speed);
      const p = at(m, `s:${id}`);
      steps.push({ walk: m.walk(`s:${id}`), moved: Math.hypot(p.x - last.x, p.y - last.y), ...p });
      last = p;
    }
    return { m, steps, layout, slimes };
  };

  it("a hop moves only in the air, a creep moves through its stretch and pull (FB-30 part 2)", () => {
    // Collect a walk of each gait from several sessions (the gait is seeded per walk).
    const seen = { hop: 0, creep: 0 };
    let creepSteps = 0;
    let creepMoved = 0;
    for (const id of ["a", "b", "c", "d", "e", "f"]) {
      const { steps } = record("idle", 120, 10, id);
      for (let i = 1; i < steps.length; i++) {
        const w = steps[i]?.walk;
        const prev = steps[i - 1]?.walk;
        if (w === null || w === undefined) continue;
        const moved = (steps[i]?.moved ?? 0) > 1e-9;
        if (w.kind === "hop") {
          seen.hop++;
          // Squash (0-.18) and landing/pause (.62-1) stand still, give or take one step.
          if (w.phase > 0.2 && w.phase < 0.6 && prev?.kind === "hop") expect(moved).toBe(true);
          if ((w.phase < 0.16 || w.phase > 0.66) && prev !== null && prev?.phase !== undefined) {
            if (prev.phase < 0.16 || prev.phase > 0.66) expect(moved).toBe(false);
          }
        } else {
          seen.creep++;
          // The inchworm keeps inching while the walk goes on.
          if (prev?.kind === "creep" && w.phase > 0.02 && w.phase < 0.98) {
            creepSteps++;
            if (moved) creepMoved++;
          }
        }
      }
    }
    expect(creepMoved / creepSteps).toBeGreaterThan(0.95);
    expect(seen.hop).toBeGreaterThan(100);
    expect(seen.creep).toBeGreaterThan(100);
  });

  it("each walk keeps one gait, and the gaits are the same on every run", () => {
    const kinds = (id: string) => {
      const out: string[] = [];
      let current: string | null = null;
      for (const s of record("idle", 300, 10, id).steps) {
        if (s.walk === null) {
          current = null;
        } else if (current === null) {
          current = s.walk.kind;
          out.push(current);
        } else expect(s.walk.kind).toBe(current);
      }
      return out;
    };
    const a = kinds("q");
    expect(a.length).toBeGreaterThan(5);
    expect(kinds("q")).toEqual(a);
    expect(new Set(a).size).toBe(2);
    expect(kinds("r")).not.toEqual(a);
  });

  it("walks at moveSpeed on average, facing the walking direction", () => {
    const m = new Motion();
    const layout = regionLayout(1200, 800);
    const slimes = [slime("x")];
    m.sync(slimes, layout);
    let from: { x: number; y: number } | null = null;
    let walked = 0;
    let steps = 0;
    let right = false;
    let last = at(m, "s:x");
    for (let i = 0; i < 60 * 120; i++) {
      m.step(1 / 60, slimes, layout, 10);
      const p = at(m, "s:x");
      const w = m.walk("s:x");
      if (w !== null) {
        if (from === null) {
          from = last;
          right = w.right;
          steps = 0;
        }
        steps++;
      } else if (from !== null) {
        // One whole walk: from where it started to where it stopped.
        walked = Math.hypot(p.x - from.x, p.y - from.y);
        expect(right).toBe(p.x >= from.x);
        expect(walked / (steps / 60)).toBeGreaterThan(9);
        expect(walked / (steps / 60)).toBeLessThan(11);
        return;
      }
      last = p;
    }
    throw new Error("the slime never walked");
  });

  it("a search hop uses the hop walk (about 20 art px) and rests in between", () => {
    const { steps } = record("search", 120);
    const hopping = steps.filter((s) => s.walk !== null);
    expect(hopping.length).toBeGreaterThan(60);
    expect(hopping.every((s) => s.walk?.search === true && s.walk.kind === "hop")).toBe(true);
    expect(steps.some((s) => s.walk === null)).toBe(true);
  });

  it("a held slime neither walks nor shows a walk", () => {
    const { m, steps, layout, slimes } = record("idle", 30);
    expect(steps.some((s) => s.walk !== null)).toBe(true);
    m.hold(new Set(["s:x"]));
    const stop = at(m, "s:x");
    for (let i = 0; i < 60 * 60; i++) {
      m.step(1 / 60, slimes, layout, 10);
      expect(m.walk("s:x")).toBeNull();
    }
    expect(at(m, "s:x")).toEqual(stop);
  });

  it("a walk in progress stops where it is when the slime enters a still animation", () => {
    const m = new Motion();
    const layout = regionLayout(600, 400);
    const slimes = [slime("x", "idle")];
    m.sync(slimes, layout);
    let moving = false;
    for (let i = 0; i < 60 * 20 && !moving; i++) {
      const before = at(m, "s:x");
      m.step(1 / 60, slimes, layout, 10);
      const now = at(m, "s:x");
      moving = now.x !== before.x || now.y !== before.y;
    }
    expect(moving).toBe(true);
    const stop = at(m, "s:x");
    for (const anim of ["think", "write", "run", "call", "sleep", "end"] as const) {
      const still = [slime("x", anim)];
      for (let i = 0; i < 60 * 10; i++) m.step(1 / 60, still, layout, 10);
      expect(at(m, "s:x")).toEqual(stop);
    }
  });

  it("keeps screen positions when the integer scale changes (no jump)", () => {
    const m = new Motion();
    const slimes = [slime("x")];
    const big = computeLayout([{ projectId: "a", name: "a", count: 2 }], 1200, 900, 3);
    m.sync(slimes, big);
    const before = at(m, "s:x");
    // Same field, scale 3 to 2 (e.g. the slimeScale setting).
    const small = computeLayout([{ projectId: "a", name: "a", count: 2 }], 1200, 900, 2);
    expect(small.scale).toBe(2);
    m.sync(slimes, small);
    const after = at(m, "s:x");
    expect(after.x * 2).toBeCloseTo(before.x * 3);
    expect(after.y * 2).toBeCloseTo(before.y * 3);
  });

  it("walks to a new region after a layout change, and drops slimes that left", () => {
    const m = new Motion();
    const slimes = [slime("x")];
    m.sync(slimes, regionLayout(1600, 1000));
    const far = at(m, "s:x");
    const small = regionLayout(120, 100);
    m.sync(slimes, small);
    const region = small.regions.get("a") as { x: number; y: number; w: number; h: number };
    const pos = m.position("s:x") as { x: number; y: number };
    expect(pos.x).toBeLessThanOrEqual(region.x + region.w);
    expect(far.x).toBeGreaterThan(0);
    m.sync([], small);
    expect(m.position("s:x")).toBeUndefined();
  });
});

describe("summary (AD-97)", () => {
  it("counts the slimes by status", () => {
    const counts = summarise(["think", "write", "call", "idle", "end", "sleep", "sleep", "stuck"]);
    expect(counts).toEqual({
      total: 8,
      working: 2,
      waiting: 1,
      idle: 2,
      asleep: 2,
      stuck: 1,
      subagents: 0,
    });
    expect(sameCounts(counts, { ...counts })).toBe(true);
    expect(sameCounts(counts, { ...counts, idle: 3 })).toBe(false);
  });
});
