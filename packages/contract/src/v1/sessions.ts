import { z } from "zod";
import { Time } from "./common.ts";

export const SessionState = z.enum(["working", "waiting", "idle", "asleep", "ended"]);
export type SessionState = z.infer<typeof SessionState>;

export const ActivityKind = z.enum([
  "thinking",
  "writing",
  "searching",
  "running",
  "calling_user",
  "idle",
  "sleeping",
]);
export type ActivityKind = z.infer<typeof ActivityKind>;

/** Where a session runs. `hub` is reserved for E02 (session host). */
export const Origin = z.enum(["plugin", "cli", "background", "hub", "unknown"]);
export type Origin = z.infer<typeof Origin>;

/** Who holds the session's terminal. E02 adds `host`. */
export const Holder = z.enum(["plugin", "none"]);
export type Holder = z.infer<typeof Holder>;

export const EndReason = z.enum(["clear", "resume", "logout", "prompt_input_exit", "other"]);
export type EndReason = z.infer<typeof EndReason>;

export const Activity = z.object({
  kind: ActivityKind,
  since: Time,
  /** Tool name of the main agent's open tool call (e.g. Bash, Edit, mcp__x__y). */
  tool: z.string().nullable(),
});
export type Activity = z.infer<typeof Activity>;

/** A roster session (AD-3: the Claude Code `sessionId` is the identity). */
export const Session = z.object({
  sessionId: z.string(),
  projectId: z.string(),
  title: z.string().max(200).nullable(),
  /** realpath of the session's working directory. */
  cwd: z.string(),
  /** `cwd` relative to the project root; `""` at the root. */
  relativeCwd: z.string(),
  origin: Origin,
  holder: Holder,
  state: SessionState,
  stateSince: Time,
  /** Set only when `state` is `waiting`. Open enum. */
  waitingFor: z.string().nullable(),
  activity: Activity,
  /** A process currently runs this session. */
  live: z.boolean(),
  pid: z.number().int().nullable(),
  /** Short id of a `--bg` session. */
  backgroundId: z.string().nullable(),
  /** working|blocked|done|failed|stopped (open). */
  backgroundState: z.string().nullable(),
  startedAt: Time.nullable(),
  lastActivityAt: Time,
  endReason: EndReason.nullable(),
});
export type Session = z.infer<typeof Session>;

/** Health of the core's sources (later stories fill real values). */
export const Health = z.object({
  agentsPoll: z.enum(["ok", "failing"]),
  swttch: z.enum(["ok", "absent", "failing", "disabled"]),
  history: z.enum(["ok", "failing"]),
  lastPollAt: Time.nullable(),
  lastHookAt: Time.nullable(),
});
export type Health = z.infer<typeof Health>;

/** `Health` before any source has reported. */
export const DEFAULT_HEALTH: Health = Object.freeze({
  agentsPoll: "ok",
  swttch: "absent",
  history: "ok",
  lastPollAt: null,
  lastHookAt: null,
});
