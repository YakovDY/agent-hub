// A hub session row with every field the contract's `Session` requires (validated against the
// zod schema in `contract.test.mjs`). `fields` may set `state`, `live`, `activity`, `steer`, etc.
export function sessionRow(sessionId, fields = {}, nowMs = Date.now()) {
  const state = fields.state ?? "idle";
  const live = fields.live ?? (state !== "asleep" && state !== "ended");
  const iso = new Date(nowMs).toISOString();
  return {
    sessionId,
    provider: "claude",
    projectId: "prj_01MA4371PRMHMM1A7N9C5ABD3Z",
    title: null,
    cwd: "/tmp/project",
    relativeCwd: "",
    origin: "hub",
    holder: live ? "host" : "none",
    state,
    stateSince: iso,
    waitingFor: state === "waiting" ? "permission" : null,
    activity: { kind: state === "working" ? "thinking" : "idle", since: iso, tool: null },
    live,
    pid: live ? 4242 : null,
    backgroundId: null,
    backgroundState: null,
    startedAt: iso,
    lastActivityAt: iso,
    endReason: null,
    steer: {
      message: live,
      interrupt: live && state === "working",
      continue: !live,
      stop: live,
      reason: live ? null : "not_live",
    },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    backgroundTasks: [],
    ...fields,
  };
}
