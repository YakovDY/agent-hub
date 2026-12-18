import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { isWaitStatus } from "../art/wait-frames.ts";
import { Scene, type Slime, slimeId } from "./scene.ts";
import { waitSequence } from "./wait.ts";

/** FB-54 part 2: the waiting takes per task kind, their entry and exit parts and sub-sequences. */

// The slime id `b` draws the cloud (think variant 1), which has no exit; `a` draws the bulb (FB-92).
const HOLD = 2000;
const projects = [{ projectId: "p", name: "p", color: "#E5484D", active: true }] as Project[];
const T0 = Date.parse("2026-12-12T10:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const task = (kind: string, since = T0) => ({
  id: `t-${kind}`,
  kind,
  description: "",
  since: iso(since),
  wakeAt: null,
});
const waiting = (id: string, ...kinds: string[]): Session =>
  ({
    sessionId: id,
    projectId: "p",
    state: "idle",
    activity: { kind: "waiting_background" },
    backgroundTasks: kinds.map((k) => task(k)),
  }) as unknown as Session;
const working = (id: string): Session =>
  ({
    sessionId: id,
    projectId: "p",
    state: "working",
    activity: { kind: "thinking" },
  }) as unknown as Session;
const live = (sessions: Session[], phase = "live") =>
  ({ projects, sessions, phase, subagents: [] }) as unknown as Parameters<Scene["apply"]>[0];
const get = (scene: Scene, id: string): Slime => scene.slimes.get(slimeId(id)) as Slime;

/** A scene whose slime `id` has been shown working since 0, on a live roster. */
function working0(id = "b"): Scene {
  const scene = new Scene();
  scene.apply(live([working(id)], "loading"), 0);
  scene.apply(live([working(id)]), 10);
  return scene;
}

describe("the wait take of a status (AD-86, FB-54 part 2)", () => {
  it("a monitor shows the spyglass: entry, the look-around loop, then the exit before the next status", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "monitor")]), 3000, HOLD);
    const s = get(scene, "b");
    expect(s.anim).toBe("wait-monitor");
    expect(s.wait?.phase).toBe("entry");
    expect(s.wait?.play.anim).toBe("wait-monitor-in");
    // The entry is 8 frames at 8 fps = 1 s; the look-around loop follows.
    scene.tick(3500, HOLD, 1);
    expect(s.wait?.play.anim).toBe("wait-monitor-in");
    scene.tick(4001, HOLD, 1);
    expect(s.wait?.phase).toBe("loop");
    expect(s.wait?.play.anim).toBe("wait-monitor");
    // The raw status leaves for `working`: the exit plays, the next status waits for it.
    scene.apply(live([working("b")]), 20_000, HOLD);
    expect(s.anim).toBe("wait-monitor");
    expect(s.wait?.phase).toBe("exit");
    expect(s.wait?.play.anim).toBe("wait-monitor-out");
    scene.tick(20_900, HOLD, 1);
    expect(s.anim).toBe("wait-monitor");
    scene.tick(21_001, HOLD, 1);
    expect(s.anim).toBe("think");
    expect(s.wait).toBeUndefined();
  });

  it("a wakeup shows the alarm clock: entry, waiting loop, exit (1.5 s each side)", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "wakeup")]), 3000, HOLD);
    const s = get(scene, "b");
    expect(s.anim).toBe("wait-wakeup");
    expect(s.wait?.play.anim).toBe("wait-wakeup-in");
    scene.tick(4400, HOLD, 1);
    expect(s.wait?.play.anim).toBe("wait-wakeup-in");
    scene.tick(4501, HOLD, 1);
    expect(s.wait?.play.anim).toBe("wait-wakeup");
    expect(s.wait?.play.end).toBe(Number.POSITIVE_INFINITY);
    scene.apply(live([working("b")]), 30_000, HOLD);
    expect(s.wait?.play.anim).toBe("wait-wakeup-out");
    scene.tick(31_400, HOLD, 1);
    expect(s.anim).toBe("wait-wakeup");
    scene.tick(31_501, HOLD, 1);
    expect(s.anim).toBe("think");
  });

  it("the exit counts toward the hold: a status that left early still waits out the hold", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "wakeup")]), 3000, HOLD);
    scene.apply(live([working("b")]), 3100, HOLD);
    const s = get(scene, "b");
    // Shown at 3000: the hold ends at 5000, later than the exit (3100 + 1500).
    scene.tick(4900, HOLD, 1);
    expect(s.anim).toBe("wait-wakeup");
    scene.tick(5001, HOLD, 1);
    expect(s.anim).toBe("think");
  });

  it("the exit is skipped for an urgent status (call, end) and for a removed slime", () => {
    for (const [session, anim] of [
      [{ ...working("b"), state: "waiting", activity: undefined }, "call"],
      [{ ...working("b"), state: "ended", activity: undefined }, "end"],
    ] as const) {
      const scene = working0();
      scene.apply(live([waiting("b", "monitor")]), 3000, HOLD);
      scene.tick(5000, HOLD, 1);
      scene.apply(live([session as unknown as Session]), 6000, HOLD);
      const s = get(scene, "b");
      expect(s.anim, anim).toBe(anim);
      expect(s.wait, anim).toBeUndefined();
    }
    const scene = working0();
    scene.apply(live([waiting("b", "monitor")]), 3000, HOLD);
    scene.apply(live([]), 6000, HOLD);
    expect(get(scene, "b").anim).toBe("end");
    expect(get(scene, "b").wait).toBeUndefined();
    // A resync drops the slime at once.
    const gone = working0();
    gone.apply(live([waiting("b", "monitor")]), 3000, HOLD);
    gone.apply(live([], "resyncing"), 6000, HOLD);
    expect(gone.slimes.size).toBe(0);
  });

  it("no entry part on a first snapshot or a resync: the loop shows at once", () => {
    const first = new Scene();
    first.apply(live([waiting("b", "monitor")], "loading"), 0, HOLD);
    expect(get(first, "b").anim).toBe("wait-monitor");
    expect(get(first, "b").wait?.phase).toBe("loop");
    expect(get(first, "b").wait?.play.anim).toBe("wait-monitor");

    const resync = working0();
    resync.apply(live([waiting("b", "wakeup")], "resyncing"), 5000, HOLD);
    expect(get(resync, "b").anim).toBe("wait-wakeup");
    expect(get(resync, "b").wait?.phase).toBe("loop");
  });

  it("the entry waits for smoothing: nothing plays while the hold keeps the old status", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "monitor")]), 500, HOLD);
    const s = get(scene, "b");
    expect(s.anim).toBe("think");
    expect(s.wait).toBeUndefined();
    scene.tick(2100, HOLD, 1);
    expect(s.anim).toBe("wait-monitor");
    expect(s.wait?.phase).toBe("entry");
  });

  it("a kind change plays the old take's exit, then the new take's entry", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "monitor")]), 3000, HOLD);
    scene.tick(6000, HOLD, 1);
    const s = get(scene, "b");
    expect(s.wait?.phase).toBe("loop");
    scene.apply(live([waiting("b", "monitor", "wakeup")]), 10_000, HOLD);
    // The newest task decides; both tasks share `since`, the later one in the list wins the tie.
    expect(s.anim).toBe("wait-monitor");
    expect(s.wait?.play.anim).toBe("wait-monitor-out");
    scene.tick(11_001, HOLD, 1);
    expect(s.anim).toBe("wait-wakeup");
    expect(s.wait?.phase).toBe("entry");
    expect(s.wait?.play.anim).toBe("wait-wakeup-in");
  });

  it("a status that returns while the exit plays cancels it", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "wakeup")]), 3000, HOLD);
    scene.tick(6000, HOLD, 1);
    scene.apply(live([working("b")]), 10_000, HOLD);
    const s = get(scene, "b");
    expect(s.wait?.phase).toBe("exit");
    scene.apply(live([waiting("b", "wakeup")]), 10_200, HOLD);
    expect(s.anim).toBe("wait-wakeup");
    expect(s.wait?.phase).toBe("loop");
    scene.tick(12_000, HOLD, 1);
    expect(s.anim).toBe("wait-wakeup");
  });

  it("an awake-idle override of a sleeper still plays the exit of a wait first", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "monitor")]), 3000, HOLD);
    scene.tick(6000, HOLD, 1);
    const s = get(scene, "b");
    scene.select({ sessionId: "b", agentId: null }, 6500);
    const asleep = { ...working("b"), state: "asleep", activity: undefined } as unknown as Session;
    scene.apply(live([asleep]), 7000, HOLD);
    expect(s.anim).toBe("wait-monitor");
    expect(s.wait?.phase).toBe("exit");
    scene.tick(8100, HOLD, 1);
    expect(s.anim).toBe("idle");
  });

  it("shell takes have no entry or exit: they switch like any status", () => {
    const scene = working0();
    scene.apply(live([waiting("b", "shell")]), 3000, HOLD);
    const s = get(scene, "b");
    expect(s.anim).toBe("wait-shell");
    expect(s.wait?.phase).toBe("loop");
    scene.apply(live([working("b")]), 9000, HOLD);
    expect(s.anim).toBe("think");
    expect(s.wait).toBeUndefined();
  });

  it("the shell pool draws every take over many entries and the unseen dot treats them like idle", () => {
    const seen = new Set<number>();
    for (let n = 0; n < 60; n++) {
      const scene = new Scene();
      scene.apply(live([waiting(`x${n}`, "shell")], "loading"), 0, HOLD);
      const s = get(scene, `x${n}`);
      seen.add(s.variant);
      expect(isWaitStatus(s.anim)).toBe(true);
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe("sub-sequences of a take (deterministic from the seed and the frame clock)", () => {
  /** The sequence of parts a slime plays over `ms`, one entry per part (a repeat counts). */
  function played(id: string, kind: string, ms: number) {
    const scene = new Scene();
    scene.apply(live([waiting(id, kind)], "loading"), 0, HOLD);
    const s = get(scene, id);
    const out: Array<{ anim: string; since: number }> = [];
    for (let t = 0; t <= ms; t += 50) {
      scene.tick(t, HOLD, 1);
      const p = s.wait?.play;
      if (p !== undefined && out.at(-1)?.since !== p.since)
        out.push({ anim: p.anim, since: p.since });
    }
    return { s, out };
  }

  /** An id whose pool draw is «Годинник» (the second shell variant). */
  const watchId = (): string => {
    for (let n = 0; n < 200; n++) {
      const scene = new Scene();
      scene.apply(live([waiting(`w${n}`, "shell")], "loading"), 0, HOLD);
      if (get(scene, `w${n}`).variant === 1) return `w${n}`;
    }
    throw new Error("no watch id found");
  };

  it("the watch plays 1 to 2 nervous loops, then one glance, repeating; both appear within a few cycles", () => {
    const id = watchId();
    const a = played(id, "shell", 120_000);
    const b = played(id, "shell", 120_000);
    expect(a.out).toEqual(b.out);
    const anims = a.out.map((p) => p.anim);
    expect(anims).toContain("wait-shell");
    expect(anims).toContain("wait-watch-look");
    // The model's timeline equals the pure function of the seed.
    const key = `${a.s.id}:wait:${a.s.entries}`;
    expect(anims.slice(0, 12)).toEqual(waitSequence("watch", key, 12));
    // Runs of nervous loops are 1 or 2 long and a glance never follows a glance.
    let run = 0;
    for (const anim of anims) {
      if (anim === "wait-shell") run++;
      else {
        expect(run).toBeGreaterThanOrEqual(1);
        expect(run).toBeLessThanOrEqual(2);
        run = 0;
      }
    }
    // Parts follow each other with no gap: each begins where the last one ended (5 s, 3 s).
    for (let i = 1; i < a.out.length; i++) {
      const gap = (a.out[i] as { since: number }).since - (a.out[i - 1] as { since: number }).since;
      expect([5000, 3000]).toContain(gap);
    }
    // Sequencing never touches smoothing's `since`.
    expect(a.s.since).toBe(0);
  });

  it("the spyglass plays 1 to 3 look-around loops, then one look at the user, repeating", () => {
    const a = played("m1", "monitor", 200_000);
    const b = played("m1", "monitor", 200_000);
    expect(a.out).toEqual(b.out);
    const anims = a.out.map((p) => p.anim);
    expect(anims).toContain("wait-monitor");
    expect(anims).toContain("wait-monitor-user");
    let run = 0;
    for (const anim of anims) {
      if (anim === "wait-monitor") run++;
      else {
        expect(run).toBeGreaterThanOrEqual(1);
        expect(run).toBeLessThanOrEqual(3);
        run = 0;
      }
    }
    // A first-sight slime has no entry; each part begins where the last ended (4 s, 3.3 s).
    expect(anims[0]).toBe("wait-monitor");
    expect(a.s.since).toBe(0);
  });

  it("with an entry, the cycles start after it, and a different seed draws a different timeline", () => {
    const key = (n: number) => `s:seed${n}:wait:1`;
    const counts = new Set<string>();
    for (let n = 0; n < 40; n++) counts.add(waitSequence("spyglass", key(n), 8).join(","));
    expect(counts.size).toBeGreaterThan(3);
    for (const seq of counts) {
      const parts = seq.split(",");
      expect(parts[0]).toBe("wait-monitor");
      expect(parts).toContain("wait-monitor-user");
    }
    // Single-loop takes have no sequence.
    expect(waitSequence("fish", key(1), 5)).toHaveLength(1);
  });
});
