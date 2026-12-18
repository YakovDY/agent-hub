import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { variantCount } from "../art/variants.ts";
import { playMs } from "./anim.ts";
import { computeLayout } from "./layout.ts";
import { Orbit, subInOffset } from "./orbit.ts";
import { ARRIVAL_WAIT_MS, Scene, type Slime, slimeId, subId } from "./scene.ts";
import { idleTurnAt, pickVariant } from "./variant.ts";

/** The E05 story 5 rules: variants on entry, idle turns, the arrival, the flinch, the orbit. */

const projects = [{ projectId: "p", name: "p", color: "#E5484D", active: true }] as Project[];
const sess = (id: string, state = "idle", kind?: string, extra: Partial<Session> = {}) =>
  ({
    sessionId: id,
    projectId: "p",
    state,
    ...(kind && { activity: { kind } }),
    ...extra,
  }) as unknown as Session;
const live = (sessions: Session[], phase = "live", subagents: unknown[] = []) =>
  ({ projects, sessions, phase, subagents }) as unknown as Parameters<Scene["apply"]>[0];
const at = (ms: number) => new Date(ms).toISOString() as Session["toolErrorAt"];
const get = (scene: Scene, id: string): Slime => scene.slimes.get(slimeId(id)) as Slime;

// The tests below that watch a `think` slime for the next status use the id `b`: it draws the cloud
// (variant 1), which has no exit part (FB-92); the bulb of the id `a` holds its exit first.
describe("pickVariant (AD-86)", () => {
  it("is seeded: the same slime, state and entry give the same variant", () => {
    const run = () => Array.from({ length: 50 }, (_, n) => pickVariant("s:a", "think", n, 2));
    expect(run()).toEqual(run());
    expect(pickVariant("s:a", "run", 5, 1)).toBe(0);
  });

  it("every multi-variant animation shows every variant over 1,000 entries, none too often", () => {
    const cases: Array<[string, boolean, number, number]> = [
      ["think", false, 2, 2 / 3],
      ["write", false, 2, 2 / 3],
      ["search", false, 2, 2 / 3],
      ["idle", false, 2, 2 / 3],
      ["sleep", false, 2, 2 / 3],
      ["appear", false, 2, 2 / 3],
      ["end", false, 3, 1 / 2],
      ["lift", false, 3, 1 / 2],
      ["sub-in", true, 2, 2 / 3],
      ["sub-work", true, 2, 2 / 3],
      ["stuck", true, 3, 1 / 2],
      ["sub-done", true, 3, 1 / 2],
      ["sub-err", true, 2, 2 / 3],
    ];
    for (const [anim, sub, n, maxShare] of cases) {
      expect(variantCount(anim, sub), anim).toBe(n);
      const seen = new Array<number>(n).fill(0);
      for (let k = 0; k < 1000; k++) (seen[pickVariant(`s:${anim}`, anim, k, n)] as number)++;
      for (const count of seen) {
        expect(count, anim).toBeGreaterThan(0);
        expect(count / 1000, anim).toBeLessThanOrEqual(maxShare);
      }
    }
  });

  it("a state entered again draws afresh, and the variant stays until the next entry", () => {
    const scene = new Scene();
    scene.apply(live([sess("b", "working", "thinking")], "loading"), 0);
    const first = get(scene, "b");
    expect(first.anim).toBe("think");
    const v = first.variant;
    // The same state shown again does not redraw.
    scene.apply(live([sess("b", "working", "thinking")]), 10);
    expect(first.variant).toBe(v);
    expect(first.entries).toBe(1);
    // Thinking, writing, thinking: each entry counts.
    scene.apply(live([sess("b", "working", "writing")]), 5000);
    expect(first.anim).toBe("write");
    scene.apply(live([sess("b", "working", "thinking")]), 10000);
    expect(first.anim).toBe("think");
    expect(first.entries).toBe(3);
    expect(first.variant).toBe(pickVariant(first.id, "think", 2, 2));
    expect(first.frameSince).toBe(first.since);
  });
});

describe("idle turns", () => {
  it("turn the idle variant every 2 to 4 minutes without touching smoothing", () => {
    const scene = new Scene();
    scene.apply(live([sess("a")], "loading"), 0);
    const slime = get(scene, "a");
    expect(slime.anim).toBe("idle");
    const since = slime.since;
    const turns: number[] = [];
    let variant = slime.variant;
    for (let t = 1000; t <= 10 * 60_000; t += 1000) {
      scene.tick(t, 2000, 1);
      if (slime.variant !== variant) {
        variant = slime.variant;
        turns.push(t);
      }
      expect(slime.since).toBe(since);
      expect(slime.pending).toBeNull();
    }
    expect(turns.length).toBeGreaterThanOrEqual(2);
    expect(turns[0]).toBeGreaterThanOrEqual(120_000);
    expect(turns[0]).toBeLessThanOrEqual(240_000 + 1000);
    for (let i = 1; i < turns.length; i++) {
      const gap = (turns[i] as number) - (turns[i - 1] as number);
      expect(gap).toBeGreaterThanOrEqual(120_000);
      expect(gap).toBeLessThanOrEqual(240_000 + 1000);
    }
    // The frames restarted at the turn (separate from smoothing's clock).
    expect(slime.frameSince).toBeGreaterThan(since);
  });

  it("follow a compressed span, seeded per slime and turn", () => {
    const scene = new Scene({ idleTurnMs: [2000, 4000] });
    scene.apply(live([sess("a")], "loading"), 0);
    const slime = get(scene, "a");
    expect(slime.idleTurnAt).toBe(idleTurnAt(slime.id, 0, 0, [2000, 4000]));
    expect(slime.idleTurnAt).toBeGreaterThanOrEqual(2000);
    expect(slime.idleTurnAt).toBeLessThanOrEqual(4000);
    // Another state clears the turn; idle again sets a fresh one.
    scene.apply(live([sess("a", "working", "running")]), 10_000);
    scene.tick(13_000, 2000, 1);
    expect(slime.anim).toBe("run");
    expect(slime.idleTurnAt).toBeUndefined();
  });
});

describe("the arrival (appear)", () => {
  it("plays once for a session that arrives on a live roster, then shows its status", () => {
    const scene = new Scene();
    scene.apply(live([sess("a")], "loading"), 0);
    scene.apply(live([sess("a")]), 10);
    scene.apply(live([sess("a"), sess("b", "working", "writing")]), 1000);
    const b = get(scene, "b");
    expect(b.anim).toBe("appear");
    expect(b.pending).toBe("write");
    expect([0, 1]).toContain(b.variant);
    const ms = playMs("appear", 1, false, b.variant);
    scene.tick(1000 + ms - 1, 2000, 1);
    expect(b.anim).toBe("appear");
    scene.tick(1000 + ms, 2000, 1);
    expect(b.anim).toBe("write");
    // The first slime was there at the first snapshot: it never played one.
    expect(get(scene, "a").entries).toBe(1);
  });

  it("is cut by call at once, and does not play without its extra atlas", () => {
    const scene = new Scene();
    scene.apply(live([sess("a")], "loading"), 0);
    scene.apply(live([sess("a")]), 10);
    scene.apply(live([sess("a"), sess("b")]), 1000);
    expect(get(scene, "b").anim).toBe("appear");
    scene.apply(live([sess("a"), sess("b", "waiting")]), 1100);
    expect(get(scene, "b").anim).toBe("call");
  });

  it("waits undrawn for the extra atlas, then plays; a slow bake fades in after the wait", () => {
    const scene = new Scene();
    let ready = false;
    const canAppear = () => ready;
    scene.apply(live([sess("a")], "loading"), 0);
    scene.apply(live([sess("a")]), 10);
    scene.apply(live([sess("a"), sess("b"), sess("c")]), 1000, 2000, { canAppear });
    const b = get(scene, "b");
    expect(b.arrivalDeadline).toBe(1000 + ARRIVAL_WAIT_MS);
    scene.tick(2000, 2000, 1);
    expect(b.anim).toBe("appear");
    expect(b.arrivalDeadline).toBeDefined();
    const c = get(scene, "c");
    scene.tick(1000 + ARRIVAL_WAIT_MS - 1, 2000, 1);
    expect(c.anim).toBe("appear");
    // Never ready: the fade-in with the status once the wait is over.
    scene.tick(1000 + ARRIVAL_WAIT_MS, 2000, 1);
    expect(c.arrivalDeadline).toBeUndefined();
    expect(c.anim).toBe("idle");
    expect(c.bornAt).toBe(1000 + ARRIVAL_WAIT_MS);
    // Ready in time: the arrival starts then.
    scene.apply(live([sess("a"), sess("b"), sess("c"), sess("d")]), 5000, 2000, { canAppear });
    ready = true;
    scene.tick(5100, 2000, 1);
    const d = get(scene, "d");
    expect(d.arrivalDeadline).toBeUndefined();
    expect(d.anim).toBe("appear");
    expect(d.since).toBe(5100);
  });

  it("plays for a session continued from history (it was ended in the roster)", () => {
    const scene = new Scene();
    scene.apply(live([sess("a"), sess("h", "ended")], "loading"), 0);
    scene.apply(live([sess("a"), sess("h", "ended")]), 10);
    expect(scene.slimes.has("s:h")).toBe(false);
    scene.apply(live([sess("a"), sess("h")]), 1000);
    expect(get(scene, "h").anim).toBe("appear");
  });

  it("never plays for a first snapshot of 500 sessions or a resync", () => {
    const scene = new Scene();
    const many = Array.from({ length: 500 }, (_, i) => sess(`s${i}`));
    scene.apply(live(many, "loading"), 0);
    expect([...scene.slimes.values()].some((s) => s.anim === "appear")).toBe(false);
    scene.apply(live([...many, sess("late")], "resyncing"), 100);
    expect(get(scene, "late").anim).not.toBe("appear");
  });

  it("fades in, with no appear, when a project is made active again; a new session still appears", () => {
    const scene = new Scene();
    const withActive = (active: boolean, sessions: Session[]) =>
      ({
        projects: [{ projectId: "p", name: "p", color: "#E5484D", active }],
        sessions,
        phase: "live",
      }) as unknown as Parameters<Scene["apply"]>[0];
    const all = [sess("a"), sess("b")];
    scene.apply(withActive(true, all), 0);
    scene.apply(withActive(true, all), 10);
    scene.apply(withActive(false, all), 100);
    scene.tick(100 + 1500, 2000, 1);
    expect(scene.slimes.size).toBe(0);
    scene.apply(withActive(true, [...all, sess("c")]), 3000);
    for (const id of ["a", "b"]) expect(get(scene, id).anim).toBe("idle");
    expect(get(scene, "c").anim).toBe("appear");
  });
});

describe("the tool-error flinch (oops)", () => {
  const working = (id: string, err?: number) =>
    sess(id, "working", "running", err === undefined ? {} : { toolErrorAt: at(err) });

  it("plays at once on a working slime, once, then the status returns", () => {
    const scene = new Scene();
    scene.apply(live([working("a")], "loading"), 0);
    scene.apply(live([working("a")]), 10);
    scene.tick(3000, 2000, 1);
    const a = get(scene, "a");
    expect(a.anim).toBe("run");
    scene.apply(live([working("a", 3000)]), 3000);
    expect(a.anim).toBe("oops");
    const ms = playMs("oops", 1);
    expect(ms).toBeLessThanOrEqual(1000);
    scene.tick(3000 + ms - 1, 2000, 1);
    expect(a.anim).toBe("oops");
    scene.tick(3000 + ms, 2000, 1);
    expect(a.anim).toBe("run");
    // The same marker again does nothing.
    scene.apply(live([working("a", 3000)]), 6000);
    expect(a.anim).toBe("run");
  });

  it("waits inside the hold and is replaced by a later raw", () => {
    const scene = new Scene();
    scene.apply(live([sess("b", "working", "thinking")], "loading"), 0);
    scene.apply(live([sess("b", "working", "thinking")]), 10);
    scene.tick(3000, 2000, 1);
    // `write` shows at 5000 (a new status), then an error 0.5 s in, inside its hold.
    scene.apply(live([sess("b", "working", "writing")]), 5000);
    const a = get(scene, "b");
    expect(a.anim).toBe("write");
    scene.apply(live([sess("b", "working", "writing", { toolErrorAt: at(5500) })]), 5500);
    expect(a.anim).toBe("write");
    expect(a.pending).toBe("oops");
    // A raw `think` 0.3 s later replaces the pending flinch.
    scene.apply(live([sess("b", "working", "thinking", { toolErrorAt: at(5500) })]), 5800);
    expect(a.pending).toBe("think");
    scene.tick(8000, 2000, 1);
    expect(a.anim).toBe("think");
  });

  it("is dropped when its own window ends before the hold does", () => {
    const scene = new Scene();
    scene.apply(live([sess("b", "working", "thinking")], "loading"), 0);
    scene.apply(live([sess("b", "working", "thinking")]), 10);
    scene.apply(live([sess("b", "working", "writing")]), 5000);
    const a = get(scene, "b");
    expect(a.anim).toBe("write");
    scene.apply(live([sess("b", "working", "writing", { toolErrorAt: at(5100) })]), 5100);
    expect(a.pending).toBe("oops");
    scene.tick(5100 + 900, 2000, 1);
    expect(a.pending).toBeNull();
    expect(a.anim).toBe("write");
  });

  it("does not play while waiting or asleep, in a first snapshot, or for an older core", () => {
    const scene = new Scene();
    scene.apply(
      live(
        [working("snap", 1000), sess("w", "waiting"), sess("z", "asleep"), working("old")],
        "loading",
      ),
      0,
    );
    scene.apply(live([working("snap", 1000), sess("w", "waiting"), sess("z", "asleep")]), 10);
    expect(get(scene, "snap").anim).toBe("run");
    scene.apply(
      live([
        working("snap", 1000),
        sess("w", "waiting", undefined, { toolErrorAt: at(9000) }),
        sess("z", "asleep", undefined, { toolErrorAt: at(9000) }),
        working("old"),
      ]),
      9000,
    );
    expect(get(scene, "w").anim).toBe("call");
    expect(get(scene, "z").anim).toBe("sleep");
    // A session without the field never flinches, and idle with a turn error stays idle.
    scene.apply(
      live([sess("q", "idle", undefined, { alert: "turn_error" } as Partial<Session>)]),
      9500,
    );
    expect(get(scene, "q").anim).not.toBe("oops");
    expect(get(scene, "q").mapped).toBe("idle");
  });
});

describe("subagent orbit with variants (R5, AD-89)", () => {
  const layout = computeLayout([{ projectId: "p", name: "p", count: 1 }], 800, 600, 3);
  const mid = { x: layout.width / 2, y: layout.height / 2 };
  const params = (over = {}) => ({
    parent: () => mid,
    layout,
    moveSpeed: 10,
    speedFactor: 1.5,
    radius: 30,
    size: 1,
    animSpeed: 1,
    ...over,
  });
  const sub = (anim: string, variant: number, leaving = false): Slime =>
    ({
      id: subId("s", "a"),
      kind: "sub",
      sessionId: "s",
      agentId: "a",
      anim,
      variant,
      leaving,
    }) as unknown as Slime;

  it("sub-in attaches at the variant's own start offset", () => {
    expect(subInOffset(0)).toBe(14);
    expect(subInOffset(1)).toBe(15);
    for (const variant of [0, 1]) {
      const orbit = new Orbit();
      const slime = sub("sub-in", variant);
      orbit.sync([slime], params());
      orbit.step(0.016, [slime], params());
      expect(orbit.position(slime.id)?.x).toBe(mid.x + subInOffset(variant));
    }
  });

  it("sub-done 1 walks the subagent to the parent's centre during its play, then it can leave", () => {
    const orbit = new Orbit();
    const slime = sub("sub-work", 0);
    orbit.sync([slime], params());
    orbit.step(0.016, [slime], params());
    const start = orbit.position(slime.id) as { x: number; y: number };
    const done = sub("sub-done", 0, true);
    const dt = 1 / 60;
    const seconds = playMs("sub-done", 1, true, 0) / 1000;
    let last = start.x;
    for (let t = 0; t < seconds; t += dt) {
      orbit.step(dt, [done], params());
      const p = orbit.position(done.id) as { x: number; y: number };
      expect(p.x).toBeLessThanOrEqual(last + 1e-9);
      last = p.x;
    }
    const end = orbit.position(done.id) as { x: number; y: number };
    expect(Math.hypot(end.x - mid.x, end.y - mid.y)).toBeLessThan(0.5);
  });

  it("keeps every subagent within the radius over 10 simulated minutes", () => {
    const orbit = new Orbit();
    const slimes = [0, 1].map((variant) => {
      const s = sub("sub-work", variant);
      (s as { id: string }).id = subId("s", `a${variant}`);
      (s as { agentId: string }).agentId = `a${variant}`;
      return s;
    });
    orbit.sync(slimes, params());
    for (let t = 0; t < 600 * 60; t++) {
      orbit.step(1 / 60, slimes, params());
      for (const s of slimes) {
        const p = orbit.position(s.id) as { x: number; y: number };
        expect(Math.hypot(p.x - mid.x, p.y - mid.y)).toBeLessThanOrEqual(30 + 1e-6);
      }
    }
  });
});
