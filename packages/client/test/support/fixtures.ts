/** A small roster as a core sends it. */
import type { Project, Session, Snapshot } from "@agent-hub/contract";

export const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
export const T = "2026-12-01T10:00:00.000Z";

export const project: Project = {
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
  name: "p1",
  rootPath: "/x/p1",
  color: "#E5484D",
  active: true,
  shape: "dome",
  ignoredFolders: [],
  sleepSweepMs: 86_400_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
};

export function session(sessionId: string): Session {
  return {
    sessionId,
    projectId: project.projectId,
    title: null,
    cwd: "/x",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "idle", since: T, tool: null },
    live: true,
    pid: null,
    backgroundId: null,
    backgroundState: null,
    startedAt: null,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: false, continue: false, stop: false, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
  };
}

export function snapshot(sessions: Session[], seq = 1): Snapshot {
  return {
    epoch: EPOCH,
    seq,
    generatedAt: T,
    core: { version: "0.1.0", startedAt: T, reconciledAt: T },
    health: {
      agentsPoll: "ok",
      swttch: "absent",
      history: "ok",
      lastPollAt: null,
      lastHookAt: null,
    },
    projects: [project],
    sessions,
    attention: [],
    subagents: [],
  };
}
