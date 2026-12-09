import type { Project, Session } from "@agent-hub/contract";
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
const STATES = ["working", "idle", "waiting", "asleep"] as const;
const KINDS = ["thinking", "writing", "searching", "running"] as const;

type Row = { sessionId: string; projectId: string; state: string; activity: { kind: string } };

/**
 * A synthetic roster: 12 projects, `n` sessions, 20% change status every 250 ms (working ones
 * cycle through every activity kind), and two sessions end every tick, so `end` plays, and are
 * replaced by new ones. No core.
 */
export function syntheticRoster(n: number): RosterSource & { stop(): void } {
  const projects = COLORS.map((color, i) => ({
    projectId: `p${i}`,
    name: `project ${String(i).padStart(2, "0")}`,
    color,
    active: true,
  })) as unknown as Project[];
  let next = n;
  let sessions: Row[] = Array.from({ length: n }, (_, i) => ({
    sessionId: `session-${i}`,
    projectId: `p${i % COLORS.length}`,
    state: "idle",
    activity: { kind: "idle" },
  }));
  const endedAt = new Map<string, number>();
  const snapshot = () =>
    ({ projects, sessions, phase: "live" }) as unknown as ReturnType<RosterSource["getState"]>;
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
        return { ...s, state: st, activity: { kind: kind as string } };
      });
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
  };
}
