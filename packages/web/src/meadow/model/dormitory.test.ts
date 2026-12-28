import type { Project } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { DORM_DX, DORM_DY, Dormitory, type Pt, SLOT_GAP, slotPoints } from "./dormitory.ts";
import { computeLayout, fieldOf, homeFraction, type Rect } from "./layout.ts";
import { type GatherParams, gaitOf, Motion } from "./motion.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import { FADE_MS, Scene, type SceneInput, type Slime } from "./scene.ts";

const FIELD: Rect = { x: 12, y: 42, w: 400, h: 300 };
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);

describe("slotPoints (FB-58 D3)", () => {
  it("puts slot 0 at the anchor and orders by distance, deterministically", () => {
    const anchor = { x: 200, y: 200 };
    const a = slotPoints(FIELD, anchor, 60);
    const b = slotPoints(FIELD, anchor, 60);
    expect(a).toEqual(b);
    expect(a[0]).toEqual(anchor);
    for (let i = 1; i < a.length; i++) {
      expect(dist(a[i] as Pt, anchor)).toBeGreaterThanOrEqual(dist(a[i - 1] as Pt, anchor) - 1e-6);
    }
    // A longer list extends the shorter one: indices never change.
    expect(slotPoints(FIELD, anchor, 200).slice(0, 60)).toEqual(a);
  });

  it("keeps every slot inside the field and no two closer than the pitch", () => {
    for (const anchor of [
      { x: 200, y: 200 },
      { x: FIELD.x, y: FIELD.y },
      { x: FIELD.x + FIELD.w, y: FIELD.y + FIELD.h },
      { x: FIELD.x + 3, y: 200 },
    ]) {
      const pts = slotPoints(FIELD, anchor, 120);
      expect(pts).toHaveLength(120);
      for (const p of pts) {
        expect(p.x).toBeGreaterThanOrEqual(FIELD.x - 1e-6);
        expect(p.x).toBeLessThanOrEqual(FIELD.x + FIELD.w + 1e-6);
        expect(p.y).toBeGreaterThanOrEqual(FIELD.y - 1e-6);
        expect(p.y).toBeLessThanOrEqual(FIELD.y + FIELD.h + 1e-6);
      }
      let min = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          min = Math.min(min, dist(pts[i] as Pt, pts[j] as Pt));
        }
      }
      expect(min).toBeGreaterThanOrEqual(SLOT_GAP - 1e-6);
    }
  });

  it("supplies 500 slots from a corner, nearest valid first, lopsided away from the edges", () => {
    const corner = { x: FIELD.x, y: FIELD.y };
    const pts = slotPoints({ x: 12, y: 42, w: 1500, h: 900 }, corner, 500);
    expect(pts).toHaveLength(500);
    expect(pts[0]).toEqual(corner);
    // The nearest valid point is the same distance as in the open, only the outside ones skipped.
    const open = slotPoints({ x: 12, y: 42, w: 1500, h: 900 }, { x: 700, y: 400 }, 500);
    const far = (list: Pt[], c: Pt) => Math.max(...list.map((p) => dist(p, c)));
    expect(far(pts, corner)).toBeGreaterThan(far(open, { x: 700, y: 400 }));
    for (let i = 1; i < pts.length; i++) {
      expect(dist(pts[i] as Pt, corner)).toBeGreaterThanOrEqual(
        dist(pts[i - 1] as Pt, corner) - 1e-6,
      );
    }
  });

  it("returns every point of a field that is too small for the request", () => {
    const tiny: Rect = { x: 0, y: 0, w: 60, h: 40 };
    const pts = slotPoints(tiny, { x: 30, y: 20 }, 50);
    expect(pts.length).toBeGreaterThan(2);
    expect(pts.length).toBeLessThan(50);
  });
});

describe("Dormitory (FB-58 D2, D3, D7)", () => {
  const made = (): Dormitory => {
    const d = new Dormitory();
    d.relayout(FIELD);
    return d;
  };

  it("stores the founder's point as a field fraction and gives it slot 0 there", () => {
    const d = made();
    d.found("a", { x: 112, y: 192 }, FIELD);
    expect(d.anchor).toEqual({ fx: 0.25, fy: 0.5 });
    expect(d.indexOf("a")).toBe(0);
    expect(d.pointOf("a")).toEqual({ x: 112, y: 192 });
  });

  it("follows the field fraction across a resize and a scale change", () => {
    const d = made();
    d.found("a", { x: 112, y: 192 }, FIELD);
    d.assign("b");
    const before = d.pointOf("b") as Pt;
    const bigger: Rect = { x: 12, y: 42, w: 800, h: 600 };
    d.relayout(bigger);
    expect(d.pointOf("a")).toEqual({ x: 12 + 0.25 * 800, y: 42 + 0.5 * 600 });
    // Indices stay; the points move with the pile.
    expect(d.indexOf("b")).toBe(1);
    expect(d.pointOf("b")).not.toEqual(before);
  });

  it("assigns the lowest free slot and frees it on release", () => {
    const d = made();
    d.found("a", { x: 200, y: 200 }, FIELD);
    expect(d.assign("b")).toBe(1);
    expect(d.assign("c")).toBe(2);
    expect(d.assign("b")).toBe(1);
    d.release("b");
    expect(d.assign("d")).toBe(1);
    expect(d.size).toBe(3);
  });

  it("keeps the anchor while any member remains, and dissolves when the last leaves", () => {
    const d = made();
    d.found("a", { x: 200, y: 200 }, FIELD);
    d.assign("b");
    d.release("a");
    expect(d.anchor).not.toBeNull();
    // The founder's hole is filled first by the next sleeper.
    expect(d.assign("c")).toBe(0);
    d.release("b");
    d.release("c");
    expect(d.anchor).toBeNull();
    expect(d.assign("x")).toBeNull();
  });

  it("does not hand out a blocked slot until its owner is a pitch away", () => {
    const d = made();
    d.found("a", { x: 200, y: 200 }, FIELD);
    d.assign("b");
    d.leave("b");
    expect(d.isBlocked(1)).toBe(true);
    expect(d.assign("c")).toBe(2);
    const slot = d.pointAt(1) as Pt;
    d.unblockFar(() => ({ x: slot.x + 5, y: slot.y }));
    expect(d.isBlocked(1)).toBe(true);
    d.unblockFar(() => ({ x: slot.x + SLOT_GAP, y: slot.y }));
    expect(d.isBlocked(1)).toBe(false);
    expect(d.assign("e")).toBe(1);
  });

  it("frees a blocked slot whose owner left the roster", () => {
    const d = made();
    d.found("a", { x: 200, y: 200 }, FIELD);
    d.assign("b");
    d.leave("b");
    d.unblockFar(() => undefined);
    expect(d.blockedCount).toBe(0);
  });

  it("places a batch in order: with no pile the first founds, the rest fill nearest first", () => {
    const d = made();
    const out = d.assignBatch(["y", "z", "x"], { fx: 0.3, fy: 0.6 });
    expect([...out.entries()]).toEqual([
      ["y", 0],
      ["z", 1],
      ["x", 2],
    ]);
    expect(d.anchor).toEqual({ fx: 0.3, fy: 0.6 });
    // With a pile it only assigns.
    const more = d.assignBatch(["w"], { fx: 0.9, fy: 0.9 });
    expect(more.get("w")).toBe(3);
    expect(d.anchor).toEqual({ fx: 0.3, fy: 0.6 });
  });

  it("gives no slot when the field is full", () => {
    const d = new Dormitory();
    d.relayout({ x: 0, y: 0, w: 30, h: 20 });
    d.found("a", { x: 15, y: 10 }, { x: 0, y: 0, w: 30, h: 20 });
    let last: number | null = 0;
    let n = 0;
    while (last !== null && n < 100) {
      last = d.assign(`m${n++}`);
    }
    expect(last).toBeNull();
    expect(n).toBeLessThan(100);
  });

  it("puts the leave point outside the pile's radius, in the field", () => {
    const d = made();
    d.found("a", { x: 200, y: 200 }, FIELD);
    for (let i = 0; i < 12; i++) d.assign(`m${i}`);
    const anchor = d.anchorPoint() as Pt;
    let radius = 0;
    for (let i = 0; i < 13; i++) radius = Math.max(radius, dist(d.pointAt(i) as Pt, anchor));
    const p = d.leavePoint(12, mulberry32(7)) as Pt;
    expect(dist(p, anchor)).toBeGreaterThan(radius);
    expect(p.x).toBeGreaterThanOrEqual(FIELD.x);
    expect(p.x).toBeLessThanOrEqual(FIELD.x + FIELD.w);
  });
});

// ---- Scene ---------------------------------------------------------------------------------

const project = (id = "p"): Project =>
  ({ projectId: id, name: id, color: "#0090FF", active: true }) as unknown as Project;
const sess = (id: string, state = "idle", since?: string) => ({
  sessionId: id,
  projectId: "p",
  state,
  stateSince: since,
});
const roster = (sessions: ReturnType<typeof sess>[], phase = "live"): SceneInput =>
  ({ projects: [project()], sessions, subagents: [], phase }) as unknown as SceneInput;

function rig(canYawn?: (slime: Slime) => boolean) {
  const pos = new Map<string, Pt>();
  const held = new Set<string>();
  const scene = new Scene();
  scene.attachDorm({
    field: () => FIELD,
    position: (id) => pos.get(id),
    held: (id) => held.has(id),
    canYawn,
  });
  scene.dorm.relayout(FIELD);
  for (const id of ["a", "b", "c", "d"])
    pos.set(`s:${id}`, { x: 100 + ((40 * id.charCodeAt(0)) % 200), y: 150 });
  return { scene, pos, held };
}
const slimeOf = (scene: Scene, id: string): Slime => scene.slimes.get(`s:${id}`) as Slime;

describe("scene: the yawn before the walk (FB-58 D5, S3)", () => {
  /** a founds the pile; b sleeps at `at` afterwards. */
  const joinAt = (at: Pt, canYawn?: (s: Slime) => boolean) => {
    const rg = rig(canYawn);
    rg.scene.apply(roster([sess("a"), sess("b")]), 0);
    rg.scene.apply(roster([sess("a", "asleep"), sess("b")]), 10_000);
    rg.pos.set("s:b", at);
    rg.scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 12_000);
    return rg;
  };

  it("plays once before the walk when the slot is at least 40 art px away", () => {
    const { scene } = joinAt({ x: 380, y: 300 });
    const d = slimeOf(scene, "b").dorm;
    expect(d?.phase).toBe("gather");
    expect([0, 1]).toContain(d?.yawn);
    expect(d?.delay).toBeGreaterThan(1);
    expect(d?.delay).toBeLessThan(2);
  });

  it("is not played when the slot is nearer than 40 px", () => {
    const { scene, pos } = joinAt({ x: 190, y: 150 });
    const slot = scene.dorm.pointOf("s:b") as Pt;
    expect(
      Math.hypot(slot.x - (pos.get("s:b") as Pt).x, slot.y - (pos.get("s:b") as Pt).y),
    ).toBeLessThan(40);
    const d = slimeOf(scene, "b").dorm;
    expect(d?.yawn).toBeUndefined();
    expect(d?.delay).toBe(0);
  });

  it("is not played for the founder", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 10_000);
    expect(slimeOf(scene, "a").dorm).toMatchObject({ phase: "rest", delay: 0 });
    expect(slimeOf(scene, "a").dorm?.yawn).toBeUndefined();
  });

  it("is not played for a slime that appears asleep", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 10_000);
    scene.apply(roster([sess("a", "asleep"), sess("c", "asleep")]), 12_000);
    const c = slimeOf(scene, "c").dorm;
    expect(c).toMatchObject({ phase: "rest", delay: 0 });
    expect(c?.yawn).toBeUndefined();
  });

  it("is not played on a first snapshot or when the extra atlas is not baked", () => {
    const rg = rig();
    rg.scene.apply(roster([sess("a", "asleep")], "loading"), 0);
    rg.scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 500);
    expect(slimeOf(rg.scene, "b").dorm?.yawn).toBeUndefined();
    const { scene } = joinAt({ x: 380, y: 300 }, () => false);
    expect(slimeOf(scene, "b").dorm).toMatchObject({ phase: "gather", delay: 0 });
    expect(slimeOf(scene, "b").dorm?.yawn).toBeUndefined();
  });

  it("a raw change during the yawn cuts it with no move", () => {
    const { scene, pos } = joinAt({ x: 380, y: 300 });
    scene.apply(roster([sess("a", "asleep"), sess("b")]), 12_500);
    expect(slimeOf(scene, "b").dorm).toBeUndefined();
    expect(pos.get("s:b")).toEqual({ x: 380, y: 300 });
  });

  it("never changes the smoothing's since", () => {
    const { scene } = joinAt({ x: 380, y: 300 });
    const b = slimeOf(scene, "b");
    const since = b.since;
    scene.tick(12_400, 2000, 1);
    expect(b.since).toBe(since);
    expect(b.anim).toBe("sleep");
  });

  it("draws one of the two takes, both reachable across sessions", () => {
    const takes = new Set<number | undefined>();
    for (let i = 0; i < 12; i++) {
      const rg = rig();
      rg.scene.apply(roster([sess("a"), sess(`b${i}`)]), 0);
      rg.scene.apply(roster([sess("a", "asleep"), sess(`b${i}`)]), 10_000);
      rg.pos.set(`s:b${i}`, { x: 380, y: 300 });
      rg.scene.apply(roster([sess("a", "asleep"), sess(`b${i}`, "asleep")]), 12_000);
      takes.add(slimeOf(rg.scene, `b${i}`).dorm?.yawn);
    }
    expect(takes).toEqual(new Set([0, 1]));
  });
});

describe("scene: dormitory membership (FB-58 D2, D4, D6)", () => {
  it("a raw sleep that returns within the hold gives no membership and no trip", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 500);
    scene.apply(roster([sess("a")]), 900);
    scene.tick(3000, 2000, 1);
    expect(slimeOf(scene, "a").dorm).toBeUndefined();
    expect(scene.dorm.anchor).toBeNull();
  });

  it("with no pile the first shown sleep founds it where the slime stands", () => {
    const { scene, pos } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    const at = pos.get("s:a") as Pt;
    scene.apply(roster([sess("a", "asleep"), sess("b")]), 10_000);
    const a = slimeOf(scene, "a");
    expect(a.anim).toBe("sleep");
    expect(a.dorm).toMatchObject({ phase: "rest", slot: 0 });
    expect(scene.dorm.anchor).toEqual({
      fx: (at.x - FIELD.x) / FIELD.w,
      fy: (at.y - FIELD.y) / FIELD.h,
    });
    expect(gaitOf(a.anim, a.dorm)).toBe("still");
  });

  it("a later shown sleep takes the nearest free slot and gathers", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b")]), 10_000);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 12_000);
    expect(slimeOf(scene, "b").dorm).toMatchObject({ phase: "gather", slot: 1 });
    expect(gaitOf("sleep", slimeOf(scene, "b").dorm)).toBe("gather");
  });

  it("two sleepers on one step: the oldest founds, the other joins as a member", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(
      roster([
        sess("a", "asleep", "2026-12-14T10:00:05.000Z"),
        sess("b", "asleep", "2026-12-14T10:00:01.000Z"),
      ]),
      10_000,
    );
    expect(slimeOf(scene, "b").dorm).toMatchObject({ phase: "rest", slot: 0 });
    expect(slimeOf(scene, "a").dorm).toMatchObject({ phase: "gather", slot: 1 });
  });

  it("a slime created asleep while a pile exists is placed in its slot, with no trip", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 10_000);
    scene.apply(roster([sess("a", "asleep"), sess("c", "asleep")]), 12_000);
    const c = slimeOf(scene, "c");
    expect(c.dorm).toMatchObject({ phase: "rest", slot: 1 });
    expect(c.bornAt).toBe(12_000);
  });

  it("created asleep with no pile: the oldest founds at its home, the rest follow it, reproducibly", () => {
    const run = () => {
      const { scene } = rig();
      scene.apply(
        roster(
          [
            sess("x", "asleep", "2026-12-14T10:00:03.000Z"),
            sess("y", "asleep", "2026-12-14T10:00:01.000Z"),
            sess("z", "asleep", "2026-12-14T10:00:02.000Z"),
          ],
          "loading",
        ),
        1000,
      );
      return scene;
    };
    const scene = run();
    const home = homeFraction("y");
    expect(scene.dorm.anchor).toEqual({ fx: home.fx, fy: home.fy });
    expect(slimeOf(scene, "y").dorm?.slot).toBe(0);
    expect(slimeOf(scene, "z").dorm?.slot).toBe(1);
    expect(slimeOf(scene, "x").dorm?.slot).toBe(2);
    expect(slimeOf(scene, "y").bornAt).toBe(1000);
    expect(slimeOf(scene, "z").bornAt).toBe(1000 + FADE_MS);
    expect(slimeOf(scene, "x").bornAt).toBe(1000 + FADE_MS);
    const again = run();
    expect(again.dorm.anchor).toEqual(scene.dorm.anchor);
    expect(slimeOf(again, "x").dorm?.slot).toBe(2);
  });

  it("when the pile empties around a carried sleeper, the oldest outsider re-founds it in place", () => {
    const { scene, pos } = rig();
    scene.apply(roster([sess("a"), sess("b"), sess("c")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b"), sess("c")]), 10_000);
    scene.apply(roster([sess("a", "asleep"), sess("b"), sess("c", "asleep")]), 12_000);
    expect(slimeOf(scene, "c").dorm?.phase).toBe("gather");
    scene.lifted("s:c", 12_500);
    expect(slimeOf(scene, "c").dorm?.phase).toBe("out");
    pos.set("s:c", { x: 300, y: 250 });
    // The founder wakes: the pile empties, and c (still asleep, outside) founds it where it is.
    scene.apply(roster([sess("a"), sess("b"), sess("c", "asleep")]), 20_000);
    // It founds where it stands and only yawns there (FB-122).
    expect(slimeOf(scene, "c").dorm).toMatchObject({ phase: "gather", slot: 0 });
    expect(scene.dorm.anchor).toEqual({
      fx: (300 - FIELD.x) / FIELD.w,
      fy: (250 - FIELD.y) / FIELD.h,
    });
    expect(slimeOf(scene, "a").dorm?.phase).toBe("leave");
    scene.apply(roster([sess("a"), sess("b", "asleep"), sess("c", "asleep")]), 25_000);
    expect(slimeOf(scene, "b").dorm).toMatchObject({ phase: "gather", slot: 1 });
  });

  it("the only member carried away re-founds the pile where it is dropped", () => {
    const { scene, pos, held } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 10_000);
    held.add("s:a");
    scene.lifted("s:a", 11_000);
    scene.tick(11_100, 2000, 1);
    expect(scene.dorm.anchor).toBeNull();
    pos.set("s:a", { x: 330, y: 100 });
    held.clear();
    scene.tick(12_000, 2000, 1);
    expect(scene.dorm.anchor).toEqual({
      fx: (330 - FIELD.x) / FIELD.w,
      fy: (100 - FIELD.y) / FIELD.h,
    });
    expect(slimeOf(scene, "a").dorm).toMatchObject({ phase: "gather", slot: 0 });
    expect(slimeOf(scene, "a").dorm?.yawn).toBeDefined();
  });

  it("a resync that keeps a member keeps the anchor; one that keeps none re-founds", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 10_000);
    const anchor = scene.dorm.anchor;
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")], "resyncing"), 11_000);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 11_500);
    expect(scene.dorm.anchor).toEqual(anchor);
    scene.apply(roster([sess("d", "asleep")], "resyncing"), 12_000);
    scene.apply(roster([sess("d", "asleep")]), 12_500);
    const home = homeFraction("d");
    expect(scene.dorm.anchor).toEqual({ fx: home.fx, fy: home.fy });
    expect(scene.slimes.has("s:a")).toBe(false);
  });

  it("an awake-shown member (selected) stays still in its slot", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a")]), 0);
    scene.apply(roster([sess("a", "asleep")]), 10_000);
    scene.select({ sessionId: "a", agentId: null }, 11_000);
    scene.tick(11_100, 2000, 1);
    const a = slimeOf(scene, "a");
    expect(a.anim).toBe("idle");
    expect(a.dorm).toMatchObject({ phase: "rest", slot: 0 });
    expect(gaitOf(a.anim, a.dorm)).toBe("still");
  });

  it("a gatherer whose raw status leaves sleep is cut and its slot freed", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 10_000);
    expect(slimeOf(scene, "b").dorm?.phase).toBe("gather");
    scene.apply(roster([sess("a", "asleep"), sess("b")]), 10_500);
    expect(slimeOf(scene, "b").dorm).toBeUndefined();
    expect(scene.dorm.has("s:b")).toBe(false);
  });

  it("a member that wakes steps out: its slot is blocked and it gets a leave target", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 10_000);
    (slimeOf(scene, "b").dorm as NonNullable<Slime["dorm"]>).phase = "rest";
    scene.apply(roster([sess("a", "asleep"), sess("b")]), 20_000);
    const b = slimeOf(scene, "b");
    expect(b.dorm?.phase).toBe("leave");
    expect(b.dorm?.to).toBeDefined();
    expect(scene.dorm.isBlocked(1)).toBe(true);
  });

  it("end frees the slot after the play", () => {
    const { scene } = rig();
    scene.apply(roster([sess("a"), sess("b")]), 0);
    scene.apply(roster([sess("a", "asleep"), sess("b", "asleep")]), 10_000);
    (slimeOf(scene, "b").dorm as NonNullable<Slime["dorm"]>).phase = "rest";
    scene.apply(roster([sess("a", "asleep")]), 11_000);
    expect(scene.dorm.has("s:b")).toBe(true);
    scene.tick(11_000 + 5000, 2000, 1);
    expect(scene.slimes.has("s:b")).toBe(false);
    expect(scene.dorm.has("s:b")).toBe(false);
  });
});

describe("scene: the way to sleep again (FB-122)", () => {
  const OPEN_B = { sessionId: "b", agentId: null };
  const both = () => roster([sess("a", "asleep"), sess("b", "asleep")]);

  /** a and b asleep in the pile, b standing in its slot. */
  const pile = () => {
    const rg = rig();
    rg.scene.apply(both(), 0);
    rg.pos.set("s:b", rg.scene.dorm.pointOf("s:b") as Pt);
    rg.pos.set("s:a", rg.scene.dorm.pointOf("s:a") as Pt);
    rg.scene.tick(1000, 2000, 1);
    return rg;
  };
  const tick = (scene: Scene, now: number) => scene.tick(now, 2000, 1);
  const click = (scene: Scene, at: number) => {
    scene.select(OPEN_B, at);
    scene.select(null, at + 1000);
  };
  const dormOf = (scene: Scene, id = "b") => slimeOf(scene, id).dorm;

  it("an activated sleeper is awake its time, then yawns in its slot", () => {
    const { scene } = pile();
    click(scene, 2000);
    tick(scene, 12_000);
    expect(slimeOf(scene, "b").anim).toBe("idle");
    expect(dormOf(scene)).toMatchObject({ phase: "rest", slot: 1 });
    tick(scene, 34_000);
    expect(slimeOf(scene, "b").anim).toBe("sleep");
    expect(dormOf(scene)).toMatchObject({ phase: "gather", slot: 1, since: 34_000 });
    expect(dormOf(scene)?.yawn).toBeDefined();
    expect(dormOf(scene)?.delay).toBeGreaterThan(1);
  });

  it("the founder and a single sleeper yawn too", () => {
    const { scene, pos } = rig();
    scene.apply(roster([sess("a", "asleep")]), 0);
    pos.set("s:a", scene.dorm.pointOf("s:a") as Pt);
    scene.select({ sessionId: "a", agentId: null }, 1000);
    scene.select(null, 2000);
    tick(scene, 34_000);
    expect(dormOf(scene, "a")).toMatchObject({ phase: "gather", slot: 0 });
    expect(dormOf(scene, "a")?.yawn).toBeDefined();
  });

  it("plays once per activation: no loop of yawns", () => {
    const { scene } = pile();
    click(scene, 2000);
    tick(scene, 34_000);
    (dormOf(scene) as NonNullable<Slime["dorm"]>).phase = "rest";
    const yawns = slimeOf(scene, "b").yawns;
    for (let t = 35_000; t < 200_000; t += 1000) {
      tick(scene, t);
      scene.apply(both(), t);
    }
    expect(slimeOf(scene, "b").yawns).toBe(yawns);
    expect(dormOf(scene)?.phase).toBe("rest");
  });

  it("a carried sleeper walks back once it is let go, into one slot of its own", () => {
    const { scene, pos, held } = pile();
    held.add("s:b");
    scene.lifted("s:b", 2000);
    pos.set("s:b", { x: 380, y: 300 });
    tick(scene, 2100);
    // Still in the hand, landing or dizzy: its own animations come first.
    expect(dormOf(scene)?.phase).toBe("out");
    held.clear();
    tick(scene, 3000);
    expect(dormOf(scene)).toMatchObject({ phase: "gather", slot: 1 });
    expect(dormOf(scene)?.yawn).toBeDefined();
    expect(scene.dorm.size).toBe(2);
  });

  it("one set down by its own slot takes it again", () => {
    const { scene } = pile();
    scene.lifted("s:b", 2000);
    tick(scene, 2100);
    expect(dormOf(scene)).toMatchObject({ phase: "gather", slot: 1 });
    expect(scene.dorm.blockedCount).toBe(0);
  });

  it("activated again on the way, it stops awake and the time starts over", () => {
    const { scene, pos } = pile();
    scene.lifted("s:b", 2000);
    pos.set("s:b", { x: 380, y: 300 });
    tick(scene, 3000);
    scene.select(OPEN_B, 3500);
    expect(slimeOf(scene, "b").anim).toBe("idle");
    expect(dormOf(scene)?.phase).toBe("out");
    expect(scene.dorm.has("s:b")).toBe(false);
    scene.select(null, 4000);
    tick(scene, 12_000);
    expect(dormOf(scene)?.phase).toBe("out");
    tick(scene, 40_000);
    expect(dormOf(scene)).toMatchObject({ phase: "gather", slot: 1 });
  });

  it("a real state ends the yawn in the slot, and the slime steps out", () => {
    const { scene } = pile();
    click(scene, 2000);
    tick(scene, 34_000);
    scene.apply(roster([sess("a", "asleep"), sess("b", "working")]), 34_500);
    expect(dormOf(scene)?.phase).not.toBe("gather");
    tick(scene, 37_000);
    expect(slimeOf(scene, "b").anim).not.toBe("sleep");
    expect(dormOf(scene)?.phase).toBe("leave");
    expect(slimeOf(scene, "b").bedtime).toBe(false);
  });

  it("waits for the status question: cancelled it plays, answered the real state wins", () => {
    for (const woke of [false, true]) {
      const { scene, pos, held } = pile();
      held.add("s:b"); // the bubble holds it
      scene.lifted("s:b", 2000);
      pos.set("s:b", { x: 380, y: 300 });
      tick(scene, 5000);
      expect(dormOf(scene)?.phase).toBe("out");
      if (woke) scene.apply(roster([sess("a", "asleep"), sess("b", "working")]), 6000);
      held.clear();
      tick(scene, 9000);
      expect(dormOf(scene)?.phase).toBe(woke ? undefined : "gather");
    }
  });
});

// ---- Motion --------------------------------------------------------------------------------

describe("motion: dormitory trips (FB-58 D5, D8, D9)", () => {
  const layout = computeLayout([{ projectId: "a", name: "a", count: 2 }], 800, 600, 1);
  const field = fieldOf(layout) as Rect;
  const fake = (id: string, dorm: Slime["dorm"], anim = "sleep") =>
    ({
      id: `s:${id}`,
      sessionId: id,
      projectId: "a",
      anim,
      dorm,
      frameSince: 0,
    }) as unknown as Slime;
  const params = (dorm: Dormitory, over: Partial<GatherParams> = {}): GatherParams => ({
    dorm,
    factor: 2,
    maxWalk: 2000,
    reduced: false,
    now: 5000,
    ...over,
  });

  function rig2(from: Pt) {
    const dorm = new Dormitory();
    dorm.relayout(field);
    dorm.found("s:f", { x: field.x + field.w * 0.7, y: field.y + field.h * 0.6 }, field);
    dorm.assign("s:x");
    const slime = fake("x", { phase: "gather", slot: 1, since: 0, delay: 0 });
    const m = new Motion();
    m.sync([slime], layout, dorm);
    m.place("s:x", from.x, from.y);
    return { dorm, slime, m, slot: dorm.pointAt(1) as Pt };
  }
  const posOf = (m: Motion, id = "s:x"): Pt => {
    const p = m.position(id) as Pt;
    return { x: p.x, y: p.y };
  };

  it("walks to the slot at moveSpeed x factor and ends exactly on it", () => {
    const { dorm, slime, m, slot } = rig2({ x: field.x + 40, y: field.y + 40 });
    const d = dist(posOf(m), slot);
    let steps = 0;
    while (slime.dorm?.phase === "gather" && steps < 60 * 60) {
      m.step(1 / 60, [slime], layout, 10, params(dorm));
      steps++;
    }
    expect(slime.dorm?.phase).toBe("rest");
    expect(posOf(m)).toEqual(slot);
    expect(steps / 60).toBeCloseTo(d / 20, 1);
    expect(slime.frameSince).toBe(5000);
    expect(m.walk("s:x")).toBeNull();
  });

  it("shows a walk while the trip runs and the slime still shows sleep", () => {
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    for (let i = 0; i < 30; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(slime.anim).toBe("sleep");
    expect(m.walk("s:x")).not.toBeNull();
  });

  it("waits `delay` seconds before the walk (the yawn's place)", () => {
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    (slime.dorm as NonNullable<Slime["dorm"]>).delay = 1;
    const start = posOf(m);
    for (let i = 0; i < 50; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(posOf(m)).toEqual(start);
    expect(m.walk("s:x")).toBeNull();
    for (let i = 0; i < 30; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(m.walk("s:x")).not.toBeNull();
  });

  it("beyond gatherMaxWalk fades out, reappears that far from the slot, then walks", () => {
    const { dorm, slime, m, slot } = rig2({ x: field.x + 5, y: field.y + 5 });
    const start = posOf(m);
    expect(dist(start, slot)).toBeGreaterThan(200);
    let steps = 0;
    let minAlpha = 1;
    let relocated: Pt | null = null;
    while (slime.dorm?.phase === "gather" && steps < 60 * 60) {
      m.step(1 / 60, [slime], layout, 10, params(dorm, { maxWalk: 50 }));
      minAlpha = Math.min(minAlpha, m.alpha("s:x"));
      if (relocated === null && dist(posOf(m), start) > 1) relocated = posOf(m);
      steps++;
    }
    expect(minAlpha).toBe(0);
    expect(dist(relocated as Pt, slot)).toBeCloseTo(50, 0);
    expect(posOf(m)).toEqual(slot);
    // 0.3 s out, 0.3 s in, then 50 px at 20 px/s.
    expect(steps / 60).toBeCloseTo(0.6 + 2.5, 0);
  });

  it("with maxWalk 0, moveSpeed 0 or reduced motion places the slime with fades, no walk", () => {
    for (const [speed, over] of [
      [10, { maxWalk: 0 }],
      [0, {}],
      [10, { reduced: true }],
    ] as const) {
      const { dorm, slime, m, slot } = rig2({ x: field.x + 5, y: field.y + 5 });
      let walked = false;
      let steps = 0;
      while (slime.dorm?.phase === "gather" && steps < 600) {
        m.step(1 / 60, [slime], layout, speed, params(dorm, over));
        if (m.walk("s:x") !== null) walked = true;
        steps++;
      }
      expect(walked).toBe(false);
      expect(posOf(m)).toEqual(slot);
      expect(steps / 60).toBeCloseTo(0.6, 1);
    }
  });

  it("a cancelled trip leaves the slime where it is; a held one stands", () => {
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    for (let i = 0; i < 30; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    m.hold(new Set(["s:x"]));
    m.step(1 / 60, [slime], layout, 10, params(dorm));
    const held = posOf(m);
    expect(m.walk("s:x")).toBeNull();
    m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(posOf(m)).toEqual(held);
    m.hold(new Set());
    slime.dorm = undefined;
    for (let i = 0; i < 120; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(posOf(m)).toEqual(held);
    expect(m.walk("s:x")).toBeNull();
  });

  it("a relayout keeps a running walk when the slot did not move, re-aims it when it did", () => {
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    for (let i = 0; i < 30; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    const walk = m.walk("s:x");
    m.sync([slime], layout, dorm);
    expect(m.walk("s:x")).toEqual(walk);
    const wider = computeLayout([{ projectId: "a", name: "a", count: 2 }], 1000, 600, 1);
    dorm.relayout(fieldOf(wider) as Rect);
    m.sync([slime], wider, dorm);
    expect(m.walk("s:x")).toBeNull();
  });

  it("a resting member snaps to its slot's new point on a relayout", () => {
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    for (let i = 0; i < 60 * 40 && slime.dorm?.phase === "gather"; i++) {
      m.step(1 / 60, [slime], layout, 10, params(dorm));
    }
    const wider = computeLayout([{ projectId: "a", name: "a", count: 2 }], 1000, 600, 1);
    dorm.relayout(fieldOf(wider) as Rect);
    m.sync([slime], wider, dorm);
    expect(posOf(m)).toEqual(dorm.pointAt(1));
  });

  it("a leave trip walks out, waits for `call`, and hands the slime back to its status", () => {
    const dorm = new Dormitory();
    dorm.relayout(field);
    const slime = fake(
      "w",
      { phase: "leave", slot: null, since: 0, delay: 0, to: { fx: 0.2, fy: 0.3 } },
      "call",
    );
    const m = new Motion();
    m.sync([slime], layout, dorm);
    const start = posOf(m, "s:w");
    for (let i = 0; i < 120; i++) m.step(1 / 60, [slime], layout, 10, params(dorm));
    expect(posOf(m, "s:w")).toEqual(start);
    (slime as { anim: string }).anim = "write";
    let steps = 0;
    while (slime.dorm !== undefined && steps < 60 * 120) {
      m.step(1 / 60, [slime], layout, 10, params(dorm));
      steps++;
    }
    const to = { x: field.x + 0.2 * field.w, y: field.y + 0.3 * field.h };
    expect(posOf(m, "s:w")).toEqual(to);
    expect(steps / 60).toBeCloseTo(dist(start, to) / 20, 1);
  });

  it("keeps a subagent within its radius of a parent that walks to the pile", async () => {
    const { Orbit } = await import("./orbit.ts");
    const { dorm, slime, m } = rig2({ x: field.x + 40, y: field.y + 40 });
    const sub = {
      id: "a:x:g",
      kind: "sub",
      sessionId: "x",
      agentId: "g",
      projectId: "a",
      anim: "sub-work",
      variant: 0,
    } as unknown as Slime;
    const orbit = new Orbit();
    const p = {
      parent: (id: string) => m.position(id),
      layout,
      moveSpeed: 10,
      speedFactor: 1.5,
      radius: 28,
      size: 1,
    };
    orbit.sync([sub], p);
    for (let i = 0; i < 60 * 30; i++) {
      m.step(1 / 60, [slime], layout, 10, params(dorm));
      orbit.step(1 / 60, [sub], p);
      const parent = posOf(m);
      const o = orbit.position("a:x:g") as Pt;
      expect(dist(parent, o)).toBeLessThanOrEqual(28 + 1e-6);
    }
  });
});

// ---- Simulation ----------------------------------------------------------------------------

describe("no-overlap simulation (FB-58 D3)", () => {
  it("300 sessions over 10 minutes: resting members never closer than the pitch, none on a blocked slot", {
    timeout: 60_000,
  }, () => {
    const layout = computeLayout([{ projectId: "p", name: "p", count: 300 }], 1400, 900, 1);
    const field = fieldOf(layout) as Rect;
    const scene = new Scene();
    const motion = new Motion();
    scene.attachDorm({
      field: () => field,
      position: (id) => motion.position(id),
      held: () => false,
    });
    scene.dorm.relayout(field);
    const rnd = mulberry32(fnv1a("fb58-sim"));
    let next = 300;
    type S = { id: string; state: string };
    let sessions: S[] = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, state: "idle" }));
    const toRoster = (): SceneInput =>
      roster(sessions.map((s) => sess(s.id, s.state, "2026-12-14T10:00:00.000Z")));
    let now = 0;
    scene.apply(toRoster(), now);
    let list: Slime[] = [];
    const mains = (): Slime[] => list;
    const refresh = () => {
      list = [...scene.slimes.values()].filter((s) => s.kind === "main");
    };
    refresh();
    motion.sync(mains(), layout, scene.dorm);
    const dt = 0.05;
    let checks = 0;
    let maxMembers = 0;
    let off = 0;
    let closest = Number.POSITIVE_INFINITY;
    let onBlocked = 0;
    for (let step = 0; step < 600 / dt; step++) {
      now += dt * 1000;
      if (step % Math.round(1 / dt) === 0) {
        sessions = sessions
          .map((s) => {
            const r = rnd();
            if (s.state === "idle" && r < 0.03) return { ...s, state: "asleep" };
            if (s.state === "asleep" && r < 0.012) return { ...s, state: "idle" };
            if (s.state === "asleep" && r > 0.995) return { ...s, state: "ended" };
            return s;
          })
          .filter((s) => s.state !== "ended" || rnd() < 0.5);
        if (sessions.length < 300) sessions.push({ id: `n${next++}`, state: "idle" });
        const changed = scene.apply(toRoster(), now);
        if (changed) {
          refresh();
          motion.sync(mains(), layout, scene.dorm);
        }
      }
      const removed = scene.tick(now, 2000, 1);
      if (removed) {
        refresh();
        motion.sync(mains(), layout, scene.dorm);
      }
      motion.step(dt, mains(), layout, 10, {
        dorm: scene.dorm,
        factor: 2,
        maxWalk: 200,
        reduced: false,
        now,
      });
      scene.dorm.unblockFar((id) => motion.position(id));
      if (step % 20 === 0) {
        const resting = mains().filter((s) => s.dorm?.phase === "rest");
        maxMembers = Math.max(maxMembers, scene.dorm.size);
        for (let i = 0; i < resting.length; i++) {
          const a = motion.position((resting[i] as Slime).id) as Pt;
          const slot = scene.dorm.pointOf((resting[i] as Slime).id) as Pt;
          off = Math.max(off, dist(a, slot));
          for (let j = i + 1; j < resting.length; j++) {
            const b = motion.position((resting[j] as Slime).id) as Pt;
            closest = Math.min(closest, dist(a, b));
          }
        }
        // A blocked slot is nobody's.
        for (const s of mains()) {
          const index = scene.dorm.indexOf(s.id);
          if (index !== undefined && scene.dorm.isBlocked(index)) onBlocked++;
        }
        checks++;
      }
    }
    expect(off).toBeLessThan(1e-6);
    expect(closest).toBeGreaterThanOrEqual(SLOT_GAP - 1e-3);
    expect(onBlocked).toBe(0);
    expect(checks).toBeGreaterThan(500);
    expect(maxMembers).toBeGreaterThan(20);
    expect(DORM_DX).toBe(20);
    expect(DORM_DY).toBe(14);
  });
});
