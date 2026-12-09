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

/** A synthetic roster: 12 projects, `n` sessions, 20% change state every 250 ms. No core. */
export function syntheticRoster(n: number): RosterSource & { stop(): void } {
  const projects = COLORS.map((color, i) => ({
    projectId: `p${i}`,
    name: `project ${String(i).padStart(2, "0")}`,
    color,
    active: true,
  })) as unknown as Project[];
  let sessions = Array.from({ length: n }, (_, i) => ({
    sessionId: `session-${i}`,
    projectId: `p${i % COLORS.length}`,
    state: "idle",
  })) as unknown as Session[];
  let state = { projects, sessions };
  const listeners = new Set<() => void>();
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    sessions = sessions.map((s, i) =>
      (i * 7 + tick) % 5 === 0
        ? ({ ...s, state: STATES[(i + tick) % STATES.length] } as unknown as Session)
        : s,
    );
    state = { projects, sessions };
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
