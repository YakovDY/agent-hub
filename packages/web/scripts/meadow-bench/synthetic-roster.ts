import type { Project } from "@agent-hub/contract";
import type { RosterSource } from "../../src/meadow/engine.ts";

const COLORS = [
  "#E5484D",
  "#F76B15",
  "#FFC53D",
  "#46A758",
  "#12A594",
  "#00A2C7",
  "#0090FF",
  "#3E63DD",
  "#8E4EC6",
  "#D6409F",
  "#AD7F58",
  "#8B8D98",
];
/** E05 story 4: the 12 projects are spread over the four shapes. */
const SHAPES = ["dome", "drop", "cube", "eared"] as const;
const STATES = ["working", "idle", "waiting", "asleep"] as const;
const KINDS = ["thinking", "writing", "searching", "running"] as const;

const SUB_STATES = ["running", "silent", "status_asked", "flagged_stuck"] as const;
const UNSEEN = "2026-12-09T00:00:00.000Z";

type Row = {
  sessionId: string;
  projectId: string;
  state: string;
  activity: { kind: string };
  unseenTurnEndAt: string | null;
  /** FB-58: when the state last changed; orders the asleep pile. */
  stateSince?: string;
  /** Story 5: the last failed tool call (the meadow flinches when it moves forward). */
  toolErrorAt?: string;
};
type SubRow = {
  sessionId: string;
  agentId: string;
  projectId: string;
  state: string;
  endReason: string | null;
};

/** 30% of idle sessions carry an unseen update (the FB-26 dot). */
const unseenFor = (index: number, state: string): string | null =>
  state === "idle" && index % 10 < 3 ? UNSEEN : null;

/**
 * (FB-58 asleep churn: 20% of the sessions change status every tick and a quarter of those go
 * asleep, then wake the same way, so gather and leave trips and the slot bookkeeping run under
 * load; a tenth start asleep.)
 *
 * A synthetic roster: 12 projects, `n` sessions, 20% change status every 250 ms (working ones
 * cycle through every activity kind), and two sessions end every tick, so `end` plays, and are
 * replaced by new ones; 30% of the idle ones have an unseen update. Plus `n` subagents over the
 * sessions: 10% change state every tick, two finish (alternating `stopped` and `interrupted`, so
 * `sub-done` and `sub-err` play) and two start. The two new sessions per tick arrive on a live
 * roster, so every tick has arrivals (`appear`). A working session reports a failed tool call
 * about 5% of the seconds (`toolErrorAt` moves forward). No core.
 */
export function syntheticRoster(
  n: number,
): RosterSource & { stop(): void; reshape(projectIndex: number, shape: string): void } {
  let projects = COLORS.map((color, i) => ({
    projectId: `p${i}`,
    name: `project ${String(i).padStart(2, "0")}`,
    color,
    active: true,
    shape: SHAPES[i % SHAPES.length],
  })) as unknown as Project[];
  let next = n;
  // FB-58: a tenth of the sessions start asleep, so the first snapshot places a whole pile.
  let sessions: Row[] = Array.from({ length: n }, (_, i) => {
    const asleep = i % 10 === 7;
    return {
      sessionId: `session-${i}`,
      projectId: `p${i % COLORS.length}`,
      state: asleep ? "asleep" : "idle",
      activity: { kind: "idle" },
      unseenTurnEndAt: asleep ? null : unseenFor(i, "idle"),
      stateSince: new Date(Date.UTC(2026, 11, 14, 0, 0, i)).toISOString(),
    };
  });
  let nextAgent = 0;
  let subs: SubRow[] = Array.from({ length: n }, (_, i) => ({
    sessionId: `session-${(i * 7) % n}`,
    agentId: `agent-${nextAgent++}`,
    projectId: `p${((i * 7) % n) % COLORS.length}`,
    state: "running",
    endReason: null,
  }));
  const finishedAt = new Map<string, number>();
  const endedAt = new Map<string, number>();
  const snapshot = () =>
    ({ projects, sessions, subagents: subs, phase: "live" }) as unknown as ReturnType<
      RosterSource["getState"]
    >;
  let state = snapshot();
  const listeners = new Set<() => void>();
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    sessions = sessions
      .filter(
        (s) => !(endedAt.has(s.sessionId) && tick - (endedAt.get(s.sessionId) as number) >= 8),
      )
      .map((s, i) => {
        if (endedAt.has(s.sessionId) || (i * 7 + tick) % 5 !== 0) return s;
        const st = STATES[(i + tick) % STATES.length] as string;
        const kind = st === "working" ? KINDS[(i + tick) % KINDS.length] : "idle";
        return {
          ...s,
          state: st,
          activity: { kind: kind as string },
          unseenTurnEndAt: unseenFor(i, st),
          stateSince: new Date().toISOString(),
        };
      });
    // About 5% of the working sessions per second: 1.25% per 250 ms tick.
    const at = new Date().toISOString();
    sessions = sessions.map((s, i) =>
      s.state === "working" && !endedAt.has(s.sessionId) && (i * 13 + tick) % 80 === 0
        ? { ...s, toolErrorAt: at }
        : s,
    );
    subs = subs
      .filter(
        (a) => !(finishedAt.has(a.agentId) && tick - (finishedAt.get(a.agentId) as number) >= 8),
      )
      .map((a, i) => {
        if (finishedAt.has(a.agentId) || (i * 3 + tick) % 10 !== 0) return a;
        return { ...a, state: SUB_STATES[(i + tick) % SUB_STATES.length] as string };
      });
    for (let k = 0; k < 2; k++) {
      const live = subs.filter((a) => !finishedAt.has(a.agentId));
      const victim = live[(tick * 53 + k * 97) % live.length];
      if (victim === undefined) continue;
      finishedAt.set(victim.agentId, tick);
      const endReason = (tick + k) % 2 === 0 ? "stopped" : "interrupted";
      subs = subs.map((a) => (a === victim ? { ...a, state: "finished", endReason } : a));
      const parent = sessions[(tick * 31 + k * 17) % sessions.length] as Row;
      subs.push({
        sessionId: parent.sessionId,
        agentId: `agent-${nextAgent++}`,
        projectId: parent.projectId,
        state: "running",
        endReason: null,
      });
    }
    for (let k = 0; k < 2; k++) {
      const victim = sessions[(tick * 37 + k * 101) % n];
      if (victim === undefined || endedAt.has(victim.sessionId)) continue;
      endedAt.set(victim.sessionId, tick);
      sessions = sessions.map((s) => (s === victim ? { ...s, state: "ended" } : s));
      sessions.push({
        sessionId: `session-${next++}`,
        projectId: victim.projectId,
        state: "idle",
        activity: { kind: "idle" },
        unseenTurnEndAt: null,
      });
    }
    state = snapshot();
    for (const l of [...listeners]) l();
  }, 250);
  return {
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    stop: () => clearInterval(timer),
    /** A `project.updated` that changes one project's shape (a re-bake under load). */
    reshape(projectIndex, shape) {
      projects = projects.map((p, i) => (i === projectIndex ? { ...p, shape } : p)) as Project[];
      state = snapshot();
      for (const l of [...listeners]) l();
    },
  };
}
