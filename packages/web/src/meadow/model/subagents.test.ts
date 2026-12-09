import type { Project } from "@agent-hub/contract";
import { SubagentEndReason, SubagentState } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { SUB_STAND_IN } from "../art/sub-frames.ts";
import { playMs } from "./anim.ts";
import { CLICK_MS, Gesture } from "./gesture.ts";
import { hitTest } from "./hit.ts";
import type { Layout } from "./layout.ts";
import { Orbit, type OrbitParams } from "./orbit.ts";
import { Scene, type SceneInput, type Slime, showsDot, slimeId, subId } from "./scene.ts";
import { mapSubagent } from "./status-map.ts";
import { summarise } from "./summary.ts";

const project = (id: string, active = true): Project =>
  ({ projectId: id, name: id, color: "#0090FF", active }) as unknown as Project;
const sess = (id: string, state = "working", extra: object = {}) => ({
  sessionId: id,
  projectId: "p",
  state,
  activity: { kind: "thinking" },
  ...extra,
});
const sub = (
  session: string,
  agent: string,
  state = "running",
  endReason: string | null = null,
) => ({
  sessionId: session,
  agentId: agent,
  projectId: "p",
  state,
  endReason,
});
const input = (
  sessions: ReturnType<typeof sess>[],
  subagents: ReturnType<typeof sub>[],
  phase = "live",
  projects = [project("p")],
): SceneInput => ({ projects, sessions, subagents, phase }) as unknown as SceneInput;
const subIds = (scene: Scene): string[] =>
  [...scene.slimes.values()]
    .filter((s) => s.kind === "sub")
    .map((s) => s.id)
    .sort();

describe("mapSubagent (AD-86)", () => {
  it("maps every state x end reason to one of the six animations, each with >= 5 frames", () => {
    const six = new Set(["sub-in", "sub-work", "sub-silent", "stuck", "sub-done", "sub-err"]);
    for (const state of [...SubagentState.options, "something-new"]) {
      for (const endReason of [...SubagentEndReason.options, null]) {
        const anim = mapSubagent({ state, endReason });
        expect(six.has(anim)).toBe(true);
        expect(SUB_STAND_IN[anim].count).toBeGreaterThanOrEqual(5);
      }
    }
    expect(mapSubagent({ state: "running" })).toBe("sub-work");
    expect(mapSubagent({ state: "silent" })).toBe("sub-silent");
    expect(mapSubagent({ state: "status_asked" })).toBe("sub-silent");
    expect(mapSubagent({ state: "flagged_stuck" })).toBe("stuck");
    expect(mapSubagent({ state: "finished", endReason: "stopped" })).toBe("sub-done");
    expect(mapSubagent({ state: "finished", endReason: "parent_returned" })).toBe("sub-done");
    expect(mapSubagent({ state: "finished", endReason: null })).toBe("sub-done");
    expect(mapSubagent({ state: "finished", endReason: "interrupted" })).toBe("sub-err");
    expect(mapSubagent({ state: "finished", endReason: "session_gone" })).toBe("sub-err");
  });
});

describe("scene subagents (R5)", () => {
  it("replays a roster event by event: ids equal the live subagents of shown, non-leaving parents", () => {
    const scene = new Scene();
    const s1 = sess("s1");
    // First snapshot: one running, one already finished (never drawn).
    scene.apply(
      input([s1], [sub("s1", "a1"), sub("s1", "a2", "finished", "stopped")], "snapshot"),
      0,
    );
    expect(subIds(scene)).toEqual([subId("s1", "a1")]);
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("sub-in");
    // Live: a start, then silent / asked / flagged / recovered.
    scene.apply(input([s1], [sub("s1", "a1"), sub("s1", "a2", "finished", "stopped")]), 100);
    scene.apply(input([s1], [sub("s1", "a1"), sub("s1", "a3"), sub("s1", "a2", "finished")]), 200);
    expect(subIds(scene)).toEqual([subId("s1", "a1"), subId("s1", "a3")]);
    const inMs = playMs("sub-in", 1, true);
    scene.tick(200 + inMs, 2000, 1);
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("sub-work");
    // Within the hold a state change waits; after it, it shows through smoothing.
    scene.apply(input([s1], [sub("s1", "a1", "silent"), sub("s1", "a3")]), 5000);
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("sub-silent");
    scene.apply(input([s1], [sub("s1", "a1", "flagged_stuck"), sub("s1", "a3")]), 5100);
    scene.tick(7200, 2000, 1);
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("stuck");
    scene.apply(input([s1], [sub("s1", "a1", "running"), sub("s1", "a3")]), 7300);
    scene.tick(9400, 2000, 1);
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("sub-work");
    // Finish observed: sub-err for interrupted, shown at once, leaves after it plays.
    scene.apply(
      input(
        [s1],
        [sub("s1", "a1", "finished", "interrupted"), sub("s1", "a3", "finished", "stopped")],
      ),
      10000,
    );
    expect(scene.slimes.get(subId("s1", "a1"))?.anim).toBe("sub-err");
    expect(scene.slimes.get(subId("s1", "a3"))?.anim).toBe("sub-done");
    scene.tick(10000 + playMs("sub-done", 1, true) - 1, 2000, 1);
    expect(scene.slimes.has(subId("s1", "a3"))).toBe(true);
    scene.tick(10000 + playMs("sub-err", 1, true), 2000, 1);
    expect(subIds(scene)).toEqual([]);
  });

  it("never draws a finish seen in a resync, and ends a live one only when observed", () => {
    const scene = new Scene();
    const s1 = sess("s1");
    scene.apply(input([s1], [sub("s1", "a1")]), 0);
    // Resync (a non-live phase): the subagent finished meanwhile.
    scene.apply(input([s1], [sub("s1", "a1", "finished", "stopped")], "resync"), 100);
    expect(subIds(scene)).toEqual([]);
    scene.apply(input([s1], [sub("s1", "a1", "finished", "stopped")]), 200);
    expect(subIds(scene)).toEqual([]);
  });

  it("removes subagents with their parent: end, removal, inactive project", () => {
    const scene = new Scene();
    const s1 = sess("s1");
    const a = sub("s1", "a1");
    scene.apply(input([s1, sess("s2")], [a, sub("s2", "b1")]), 0);
    expect(subIds(scene)).toHaveLength(2);
    scene.apply(input([sess("s1", "ended"), sess("s2")], [a, sub("s2", "b1")]), 100);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("end");
    expect(subIds(scene)).toEqual([subId("s2", "b1")]);
    scene.apply(input([sess("s2")], [a, sub("s2", "b1")]), 200);
    expect(subIds(scene)).toEqual([subId("s2", "b1")]);
    scene.apply(input([sess("s2")], [sub("s2", "b1")], "live", [project("p", false)]), 300);
    // The parent plays `end` (FB-30); its subagent leaves at once.
    expect(subIds(scene)).toEqual([]);
    expect(scene.slimes.get(slimeId("s2"))?.anim).toBe("end");
    scene.tick(300 + 5000, 2000, 1);
    expect(scene.slimes.size).toBe(0);
    scene.apply(input([sess("s2")], [sub("s2", "b1")]), 400);
    expect(subIds(scene)).toEqual([subId("s2", "b1")]);
  });

  it("cancels a finishing subagent that comes back, and skips a parent without a slime", () => {
    const scene = new Scene();
    const s1 = sess("s1");
    scene.apply(input([s1], [sub("s1", "a1")]), 0);
    scene.apply(input([s1], [sub("s1", "a1", "finished", "stopped")]), 100);
    expect(scene.slimes.get(subId("s1", "a1"))?.leaving).toBe(true);
    scene.apply(input([s1], [sub("s1", "a1", "running")]), 200);
    const back = scene.slimes.get(subId("s1", "a1")) as Slime;
    expect(back.leaving).toBe(false);
    expect(back.anim).toBe("sub-work");
    scene.apply(input([s1], [sub("s1", "a1"), sub("ghost", "x1")]), 300);
    expect(subIds(scene)).toEqual([subId("s1", "a1")]);
  });

  it("counts subagents and flagged ones in the summary", () => {
    expect(summarise(["idle", "think"], ["sub-work", "stuck", "sub-silent"])).toMatchObject({
      total: 2,
      subagents: 3,
      stuck: 1,
    });
  });
});

describe("selection and the awake rule (AD-90, OQ-E05-5)", () => {
  it("an asleep session shows idle at once when selected, idle until 10-30 s after, then sleep", () => {
    const scene = new Scene();
    const asleep = sess("s1", "asleep");
    scene.apply(input([asleep], []), 0);
    const slime = scene.slimes.get(slimeId("s1")) as Slime;
    expect(slime.anim).toBe("sleep");
    expect(scene.select({ sessionId: "s1", agentId: null }, 1000)).toBe(true);
    expect(slime.anim).toBe("idle");
    // Still asleep for real while selected.
    scene.apply(input([asleep], []), 5000);
    expect(slime.anim).toBe("idle");
    scene.select(null, 6000);
    for (const t of [6000, 9000, 15900]) {
      scene.tick(t, 2000, 1);
      expect(slime.anim).toBe("idle");
    }
    // The window is seeded 10-30 s long.
    expect(slime.awakeUntil).toBeGreaterThanOrEqual(16000);
    expect(slime.awakeUntil).toBeLessThanOrEqual(36000);
    scene.tick(36001, 2000, 1);
    expect(slime.anim).toBe("sleep");
  });

  it("is deterministic per session and shows a real wake through normal smoothing", () => {
    const run = () => {
      const scene = new Scene();
      scene.apply(input([sess("s1", "asleep")], []), 0);
      scene.select({ sessionId: "s1", agentId: null }, 0);
      scene.select(null, 0);
      return (scene.slimes.get(slimeId("s1")) as Slime).awakeUntil;
    };
    expect(run()).toBe(run());
    const scene = new Scene();
    scene.apply(input([sess("s1", "asleep")], []), 0);
    scene.select({ sessionId: "s1", agentId: null }, 0);
    scene.select(null, 100);
    scene.apply(input([sess("s1", "working")], []), 5000);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("think");
  });

  it("selecting a subagent keeps its session awake and does not time out while selected", () => {
    const scene = new Scene();
    scene.apply(input([sess("s1", "asleep")], []), 0);
    scene.select({ sessionId: "s1", agentId: "a1" }, 0);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("idle");
    scene.tick(100000, 2000, 1);
    expect(scene.slimes.get(slimeId("s1"))?.anim).toBe("idle");
    expect(scene.select({ sessionId: "s1", agentId: "a1" }, 1)).toBe(false);
  });

  it("the dot shows over idle or asleep main slimes with an unseen update only", () => {
    const scene = new Scene();
    const at = "2026-12-09T10:00:00Z";
    scene.apply(
      input(
        [
          sess("a", "idle", { unseenTurnEndAt: at }),
          sess("b", "asleep", { unseenTurnEndAt: at }),
          sess("c", "working", { unseenTurnEndAt: at }),
          sess("d", "idle", { unseenTurnEndAt: null }),
          sess("e", "idle"),
        ],
        [],
      ),
      0,
    );
    const dots = [...scene.slimes.values()].filter(showsDot).map((s) => s.sessionId);
    expect(dots).toEqual(["a", "b"]);
    scene.apply(input([sess("a", "idle", { unseenTurnEndAt: null })], []), 100);
    expect([...scene.slimes.values()].some(showsDot)).toBe(false);
  });
});

describe("orbit (AD-89)", () => {
  const layout: Layout = { scale: 3, width: 400, height: 300, regions: new Map() };
  const mk = (sessionId: string, agentId: string, anim: Slime["anim"] = "sub-work"): Slime =>
    ({
      id: subId(sessionId, agentId),
      kind: "sub",
      sessionId,
      agentId,
      anim,
      since: 0,
      pending: null,
    }) as unknown as Slime;

  it("keeps three subagents within the radius for 10 minutes at 1/60 s steps", () => {
    const parent = { x: 200, y: 150 };
    const subs = [mk("s", "1"), mk("s", "2"), mk("s", "3")];
    const params: OrbitParams = {
      parent: () => parent,
      layout,
      moveSpeed: 10,
      speedFactor: 1.5,
      radius: 28,
      size: 1,
    };
    const orbit = new Orbit();
    orbit.sync(subs, params);
    const dt = 1 / 60;
    let walked = 0;
    let before = new Map(subs.map((s) => [s.id, { ...(orbit.position(s.id) as object) }]));
    for (let step = 0; step < 36000; step++) {
      // The parent wanders too, so the clamp has work to do.
      parent.x = 200 + Math.sin(step / 900) * 60;
      parent.y = 150 + Math.cos(step / 1300) * 40;
      orbit.step(dt, subs, params);
      for (const s of subs) {
        const p = orbit.position(s.id) as { x: number; y: number };
        expect(Math.hypot(p.x - parent.x, p.y - parent.y)).toBeLessThanOrEqual(28 + 1e-9);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(300);
      }
      if (step % 600 === 0)
        before = new Map(subs.map((s) => [s.id, { ...(orbit.position(s.id) as object) }]));
      walked++;
    }
    expect(walked).toBe(36000);
    expect(before.size).toBe(3);
  });

  it("a free walking step moves exactly moveSpeed x factor / 60 art px", () => {
    const parent = { x: 200, y: 150 };
    const s = mk("s", "1");
    const params: OrbitParams = {
      parent: () => parent,
      layout,
      moveSpeed: 10,
      speedFactor: 1.5,
      radius: 28,
      size: 1,
    };
    const orbit = new Orbit();
    orbit.sync([s], params);
    const dt = 1 / 60;
    let last = { ...(orbit.position(s.id) as { x: number; y: number }) };
    let measured = 0;
    for (let step = 0; step < 6000 && measured < 20; step++) {
      orbit.step(dt, [s], params);
      const p = orbit.position(s.id) as { x: number; y: number };
      const moved = Math.hypot(p.x - last.x, p.y - last.y);
      // Mid-walk steps (not the arrival step, not a rest) are exactly one stride.
      if (moved > 0.2) {
        expect(moved).toBeCloseTo((10 * 1.5) / 60, 9);
        measured++;
      }
      last = { ...p };
    }
    expect(measured).toBeGreaterThan(5);
  });

  it("starts attached at the parent plus 14 and, with moveSpeed 0, moves only through the clamp", () => {
    const parent = { x: 100, y: 100 };
    const s = mk("s", "1", "sub-in");
    const params: OrbitParams = {
      parent: () => parent,
      layout,
      moveSpeed: 0,
      speedFactor: 1.5,
      radius: 28,
      size: 1,
    };
    const orbit = new Orbit();
    orbit.sync([s], params);
    expect(orbit.position(s.id)).toMatchObject({ x: 114, y: 100 });
    parent.x = 120;
    orbit.step(1 / 60, [s], params);
    expect(orbit.position(s.id)).toMatchObject({ x: 134, y: 100 });
    s.anim = "sub-work";
    for (let i = 0; i < 600; i++) orbit.step(1 / 60, [s], params);
    expect(orbit.position(s.id)).toMatchObject({ x: 134, y: 100 });
    // The parent leaves the radius: the clamp pulls the subagent along.
    parent.x = 200;
    orbit.step(1 / 60, [s], params);
    const p = { ...(orbit.position(s.id) as { x: number; y: number }) };
    expect(Math.hypot(p.x - 200, p.y - 100)).toBeCloseTo(28);
    // Rescaling with the field keeps screen positions.
    orbit.sync([s], { ...params, layout: { ...layout, scale: 1 } });
    expect((orbit.position(s.id) as { x: number }).x).toBeCloseTo(p.x * 3);
  });
});

describe("gesture (AD-91)", () => {
  it("down and up within 250 ms and 4 px is one click at the press point", () => {
    const g = new Gesture();
    g.down(10, 10, 1000);
    g.move(12, 11);
    expect(g.up(13, 12, 1000 + CLICK_MS)).toEqual({ kind: "click", x: 10, y: 10 });
    expect(g.up(13, 12, 1100)).toBeNull();
  });

  it("a 300 ms press, a 5 px move, a move out and back, or a cancel gives nothing", () => {
    const g = new Gesture();
    g.down(0, 0, 0);
    expect(g.up(0, 0, 300)).toBeNull();
    g.down(0, 0, 0);
    g.move(5, 0);
    expect(g.up(5, 0, 100)).toBeNull();
    g.down(0, 0, 0);
    g.move(8, 0);
    g.move(0, 0);
    expect(g.up(0, 0, 100)).toBeNull();
    g.down(0, 0, 0);
    g.cancel();
    expect(g.up(0, 0, 100)).toBeNull();
  });
});

describe("hit test on body boxes (S1b review low)", () => {
  it("a point in the cell but outside the body hits nothing; the top-most z wins", () => {
    const boxes = [
      { id: "a", x: 10, y: 10, w: 20, h: 18, z: 5 },
      { id: "b", x: 20, y: 12, w: 20, h: 18, z: 9 },
    ];
    expect(hitTest(boxes, 5, 5)).toBeNull();
    expect(hitTest(boxes, 12, 20)).toBe("a");
    expect(hitTest(boxes, 25, 20)).toBe("b");
    expect(hitTest([...boxes, { id: "c", x: 0, y: 0, w: 99, h: 99, z: 1e6 }], 25, 20)).toBe("c");
  });
});
