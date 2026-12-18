// The texts the guard sends to sessions. English; no secrets.
import { describeConditions } from "./policy.mjs";

const WHY = {
  limit_reset: "the five-hour usage window has reset after the limit was reached",
  stalled: "the session has been idle without waiting for you for a while and budget remains",
};

/** `extra` is the user's own `--prompt-file` text, appended as given. */
export function wakeText({ reason, cfg, sessionId, guardPath, extra = "" }) {
  const lines = [
    "[agent-hub session guard] This is an automatic wake-up from the guard, not a message from the user.",
    `Why: ${WHY[reason] ?? reason}.`,
    `Active stop conditions: ${describeConditions(cfg).join("; ")}.`,
    "Read docs/pause-status.md, continue the planned work, and relaunch or resume any agents that were stopped.",
    `Before each new piece of work run: node ${guardPath} check (CONTINUE: go on; PAUSE: wait; STOP: wrap up).`,
    `When all the work is finished run: node ${guardPath} done --session ${sessionId} (you, the main session; a subagent never runs it).`,
  ];
  if (extra.trim() !== "") lines.push("", extra.trim());
  return lines.join("\n");
}

export function wrapUpText({ reason }) {
  return [
    "[agent-hub session guard] A stop condition is met, so this run is ending.",
    `Reason: ${reason}.`,
    "Commit the work in progress, update docs/pause-status.md with where you stopped and how to resume, and do not start anything new.",
  ].join("\n");
}
