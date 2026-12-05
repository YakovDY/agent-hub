import { z } from "zod";
import { Time } from "./common.ts";
import { SteerCapabilities } from "./steer.ts";
import { SubagentCounts } from "./watchdog.ts";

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

/** Who holds the session's terminal: the IDE plugin, a hub session host (E02), or nothing. */
export const Holder = z.enum(["plugin", "host", "none"]);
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

/**
 * `Session.alert` values (AD-58; open enum, clients ignore values they do not know):
 * `turn_error` — the last turn of the main agent ended in an error other than an interrupt.
 */
export const SessionAlert = Object.freeze({ turnError: "turn_error" } as const);

/**
 * `Session.warning` values (AD-42, AD-43; open enum, clients show a generic warning for values
 * they do not know): `continued_in_hub` — a plugin-origin session is held by a hub session host
 * (do not continue it in PhpStorm at the same time); `second_writer` — another live process
 * also runs this host-held session (row HL6: the CLI does not refuse it and the conversation
 * may fork; the hub stops neither process).
 */
export const SessionWarning = Object.freeze({
  continuedInHub: "continued_in_hub",
  secondWriter: "second_writer",
} as const);

/** A roster session (AD-3: the Claude Code `sessionId` is the identity). */
export const Session = z.object({
  sessionId: z.string(),
  /** The agent provider (FB-15); absent means `claude`. The core always sends it. */
  provider: z.string().optional(),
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
  /** What the router can do for this session right now (AD-40); clients enable controls only from it. */
  steer: SteerCapabilities,
  /**
   * `continued_in_hub` or `second_writer` (open enum, see `SessionWarning`), or null;
   * `session.updated` fires when it changes.
   */
  warning: z.string().nullable(),
  /** Open attention requests of the session (E03); `session.updated` fires when it changes. */
  attentionCount: z.number().int().min(0),
  /** Artifacts the session shared (E02 story 6); `session.updated` fires when it changes. */
  artifactCount: z.number().int().min(0),
  /** Subagents of the session (E04); `session.updated` fires when they change. */
  subagentCounts: SubagentCounts,
  /**
   * A mark on the session, not a request (AD-58): `turn_error` (open enum, see `SessionAlert`)
   * or null; cleared at the next turn start. `session.updated` fires when it changes.
   */
  alert: z.string().nullable(),
  /** When `alert` was set; null with it. */
  alertAt: Time.nullable(),
});
export type Session = z.infer<typeof Session>;

/**
 * One not-live session in a project's history (AD-26): read from Claude Code's session list
 * per known directory and joined with the hub index. `title` is `customTitle`, else
 * `summary`, cut to 200 characters; `origin` is null for a session the hub never saw.
 */
export const SessionHistoryItem = z.object({
  sessionId: z.string(),
  projectId: z.string(),
  title: z.string().max(200).nullable(),
  relativeCwd: z.string(),
  state: z.enum(["asleep", "ended"]),
  removed: z.boolean(),
  /** The later of the transcript's last change and the hub's `lastActivityAt`. */
  lastActivityAt: Time,
  createdAt: Time.nullable(),
  origin: Origin.nullable(),
  gitBranch: z.string().nullable(),
});
export type SessionHistoryItem = z.infer<typeof SessionHistoryItem>;

/** `GET /api/v1/projects/{projectId}/history`: newest activity first; `nextCursor` is opaque. */
export const ProjectHistory = z.object({
  items: z.array(SessionHistoryItem),
  nextCursor: z.string().nullable(),
});
export type ProjectHistory = z.infer<typeof ProjectHistory>;

/** `limit` bounds of the history route. */
export const HISTORY_LIMIT = Object.freeze({ min: 1, max: 200, default: 50 });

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
