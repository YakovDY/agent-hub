import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { playMs } from "./anim.ts";
import { Scene, type Slime, slimeId } from "./scene.ts";

/**
 * FB-92: `think` variant 2, the bulb, is a loop of unlit eye sweeps with an exit part
 * (`think-out`) that lights the bulb once the thinking is over. The exit reuses the waiting takes'
 * mechanism (`model/wait.ts`, `#applyRaw` and `#hold` in the scene).
 */

const HOLD = 2000;
const projects = [{ projectId: "p", name: "p", color: "#E5484D", active: true }] as Project[];
const T0 = Date.parse("2026-12-18T10:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const sess = (id: string, state: string, kind?: string, extra: object = {}): Session =>
  ({
    sessionId: id,
    projectId: "p",
    state,
    activity: kind === undefined ? undefined : { kind },
    ...extra,
  }) as unknown as Session;
const thinking = (id: string): Session => sess(id, "working", "thinking");
const idle = (id: string): Session => sess(id, "idle");
const writing = (id: string, extra: object = {}): Session => sess(id, "working", "writing", extra);
const live = (sessions: Session[], phase = "live") =>
  ({ projects, sessions, phase, subagents: [] }) as unknown as Parameters<Scene["apply"]>[0];
const get = (scene: Scene, id: string): Slime => scene.slimes.get(slimeId(id)) as Slime;

/** The exit's length in ms at speed 1: 5 frames at 5 fps. */
const EXIT_MS = playMs("think-out", 1);

/** A session id whose first `think` entry draws variant 2 (the bulb) or variant 1 (the cloud). */
function idWith(variant: number): string {
  for (let n = 0; n < 200; n++) {
    const scene = new Scene();
    scene.apply(live([thinking(`t${n}`)], "loading"), 0);
    if (get(scene, `t${n}`).variant === variant) return `t${n}`;
  }
  throw new Error("no id found");
}
const BULB = idWith(1);
const CLOUD = idWith(0);

/** A scene whose slime has shown `think` since 10 on a live roster. */
function thinking0(id = BULB): Scene {
  const scene = new Scene();
  scene.apply(live([thinking(id)], "loading"), 0);
  scene.apply(live([thinking(id)]), 10);
  return scene;
}

describe("the bulb's exit (FB-92)", () => {
  it("the exit is 1 s: 5 frames at 5 fps", () => {
    expect(EXIT_MS).toBe(1000);
  });

  it("the bulb loops its own row; when the status leaves think the exit plays once, then the next status shows", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    expect(s.variant).toBe(1);
    expect(s.wait?.phase).toBe("loop");
    expect(s.wait?.play).toMatchObject({ anim: "think", variant: 1 });
    scene.apply(live([idle(BULB)]), 3000, HOLD);
    expect(s.anim).toBe("think");
    expect(s.wait?.phase).toBe("exit");
    expect(s.wait?.play).toMatchObject({ anim: "think-out", variant: 0, since: 3000 });
    scene.tick(3900, HOLD, 1);
    expect(s.anim).toBe("think");
    scene.tick(4001, HOLD, 1);
    expect(s.anim).toBe("idle");
    expect(s.wait).toBeUndefined();
  });

  it("a status that left early: the loop plays on and the exit ends with the hold", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([idle(BULB)]), 300, HOLD);
    // Shown since 0: the hold ends at 2000, so the 1 s exit begins at 1000, not at 300.
    expect(s.wait?.phase).toBe("loop");
    scene.tick(990, HOLD, 1);
    expect(s.wait?.phase).toBe("loop");
    scene.tick(1000, HOLD, 1);
    expect(s.wait).toMatchObject({ phase: "exit", exitSince: 1000 });
    scene.tick(1990, HOLD, 1);
    expect(s.anim).toBe("think");
    scene.tick(2000, HOLD, 1);
    expect(s.anim).toBe("idle");
  });

  it("an exit that is due is dropped when think comes back, and for the flinch or a call", () => {
    const back = thinking0();
    back.apply(live([idle(BULB)]), 300, HOLD);
    back.apply(live([thinking(BULB)]), 600, HOLD);
    back.tick(1500, HOLD, 1);
    expect(get(back, BULB).wait?.phase).toBe("loop");
    back.tick(2500, HOLD, 1);
    expect(get(back, BULB).anim).toBe("think");

    const flinch = thinking0();
    flinch.apply(live([writing(BULB, { toolErrorAt: iso(T0) })]), 300, HOLD);
    flinch.apply(live([writing(BULB, { toolErrorAt: iso(T0 + 400) })]), 400, HOLD);
    expect(get(flinch, BULB).raw).toBe("oops");
    expect(get(flinch, BULB).wait?.exitDue).toBeUndefined();

    const call = thinking0();
    call.apply(live([idle(BULB)]), 300, HOLD);
    call.apply(live([sess(BULB, "waiting")]), 600, HOLD);
    expect(get(call, BULB).anim).toBe("call");
  });

  it("the cloud (variant 1) has no exit", () => {
    const scene = thinking0(CLOUD);
    const s = get(scene, CLOUD);
    expect(s.variant).toBe(0);
    expect(s.wait).toBeUndefined();
    scene.apply(live([idle(CLOUD)]), 3000, HOLD);
    expect(s.anim).toBe("idle");
  });

  it("no exit for an urgent status (call, end) or a removed slime", () => {
    for (const [session, anim] of [
      [sess(BULB, "waiting"), "call"],
      [sess(BULB, "ended"), "end"],
    ] as const) {
      const scene = thinking0();
      scene.apply(live([session]), 3000, HOLD);
      expect(get(scene, BULB).anim, anim).toBe(anim);
      expect(get(scene, BULB).wait, anim).toBeUndefined();
    }
    const gone = thinking0();
    gone.apply(live([]), 3000, HOLD);
    expect(get(gone, BULB).anim).toBe("end");
    expect(get(gone, BULB).wait).toBeUndefined();
  });

  it("no exit for the tool-error flinch: oops shows by the plain hold rule", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([writing(BULB, { toolErrorAt: iso(T0) })]), 3000, HOLD);
    scene.apply(live([writing(BULB, { toolErrorAt: iso(T0 + 3100) })]), 3100, HOLD);
    expect(s.raw).toBe("oops");
    expect(s.wait?.phase).not.toBe("exit");
    expect(s.anim).toBe("oops");
  });

  it("no exit for a change that came with a first snapshot or a resync", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([idle(BULB)], "resyncing"), 3000, HOLD);
    expect(s.quiet).toBe(true);
    expect(s.anim).toBe("idle");
    expect(s.wait).toBeUndefined();
  });

  it("no exit when its art is not baked", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([idle(BULB)]), 3000, HOLD, { canExit: () => false });
    expect(s.anim).toBe("idle");
    expect(s.wait).toBeUndefined();
    // And with the art baked the same change plays it.
    const baked = thinking0();
    baked.apply(live([idle(BULB)]), 3000, HOLD, { canExit: () => true });
    expect(get(baked, BULB).wait?.phase).toBe("exit");
  });

  it("a status that returns while the exit plays goes back to the loop", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([idle(BULB)]), 3000, HOLD);
    expect(s.wait?.phase).toBe("exit");
    scene.apply(live([thinking(BULB)]), 3200, HOLD);
    expect(s.anim).toBe("think");
    expect(s.wait?.phase).toBe("loop");
    expect(s.wait?.play).toMatchObject({ anim: "think", variant: 1, since: 3200 });
    scene.tick(6000, HOLD, 1);
    expect(s.anim).toBe("think");
  });

  it("a change during the exit shows the latest status after it, and the exit never plays twice", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.apply(live([idle(BULB)]), 3000, HOLD);
    const exitSince = s.wait?.exitSince;
    scene.apply(live([writing(BULB)]), 3300, HOLD);
    scene.apply(live([idle(BULB)]), 3600, HOLD);
    scene.apply(live([writing(BULB)]), 3800, HOLD);
    expect(s.wait?.phase).toBe("exit");
    expect(s.wait?.exitSince).toBe(exitSince);
    scene.tick(3950, HOLD, 1);
    expect(s.anim).toBe("think");
    scene.tick(4001, HOLD, 1);
    // The latest status shows, the ones in between never did.
    expect(s.anim).toBe("write");
    expect(s.wait).toBeUndefined();
  });

  it("lets an awake-idle override of a sleeper play the exit first", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.select({ sessionId: BULB, agentId: null }, 2500);
    scene.apply(live([sess(BULB, "asleep")]), 3000, HOLD);
    expect(s.wait?.phase).toBe("exit");
    scene.tick(4100, HOLD, 1);
    expect(s.anim).toBe("idle");
  });

  it("a longer exit at a slower animation speed counts toward the hold too", () => {
    const scene = thinking0();
    const s = get(scene, BULB);
    scene.tick(100, HOLD, 0.5);
    scene.apply(live([idle(BULB)]), 3000, HOLD, { speed: 0.5 });
    scene.tick(4900, HOLD, 0.5);
    expect(s.anim).toBe("think");
    scene.tick(5001, HOLD, 0.5);
    expect(s.anim).toBe("idle");
  });

  it("what is shown never trails the real status by more than the hold plus one exit, over a long random run", () => {
    // A seeded walk over statuses that flip fast, as agents do between thinking and tools.
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const makers = [thinking, idle, (id: string) => writing(id)];
    for (const id of [BULB, CLOUD]) {
      const scene = thinking0(id);
      const s = get(scene, id);
      let raw = "think";
      let changedAt = 10;
      let t = 10;
      // The exits seen, as one entry per time the status left the bulb; a new one needs the loop back first.
      const exits = new Set<string>();
      let lastPhase = "";
      let lastExit = Number.NaN;
      for (let k = 0; k < 400; k++) {
        t += 25 + Math.floor(rnd() * 300);
        const next = makers[Math.floor(rnd() * makers.length)] as (id: string) => Session;
        const session = next(id);
        const nextRaw =
          session.state === "idle"
            ? "idle"
            : session.activity?.kind === "writing"
              ? "write"
              : "think";
        if (nextRaw !== raw) {
          raw = nextRaw;
          changedAt = t;
        }
        scene.apply(live([session]), t, HOLD);
        for (let step = 0; step < 6; step++) {
          scene.tick(t + step * 50, HOLD, 1);
          if (s.anim !== raw) {
            expect(
              t + step * 50 - changedAt,
              `${id} ${k}: ${s.anim} vs ${raw}`,
            ).toBeLessThanOrEqual(HOLD + EXIT_MS);
          }
          // An exit in progress never restarts: a second exit needs the loop to come back first.
          const phase = s.wait?.phase ?? "";
          if (phase === "exit") {
            if (lastPhase === "exit") expect(s.wait?.exitSince).toBe(lastExit);
            lastExit = s.wait?.exitSince as number;
            exits.add(`${s.entries}:${lastExit}`);
          }
          lastPhase = phase;
        }
        t += 5 * 50;
      }
      // Every new entry into think draws a variant afresh, so both slimes meet the bulb in a long run.
      expect(exits.size, id).toBeGreaterThan(5);
    }
  });
});
