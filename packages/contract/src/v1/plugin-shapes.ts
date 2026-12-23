/**
 * Plain data shapes the core hands to a provider plugin and the plugin hands back: the roster's
 * stored session record, the fields of one `share_artifact` call and the reconcile's trigger and
 * poll outcome. Types only, no runtime code. They moved here from the core's `store/sessions`,
 * `domain/artifacts` and `reconcile` modules, which re-export them.
 */
import type { ActivityKind, EndReason, Holder, Origin, SessionState } from "./sessions.ts";

/** One session as the roster holds and stores it. Times are epoch ms. */
export interface SessionRecord {
  sessionId: string;
  /** `claude` or the id of a configured provider plugin; fixed at first sight (FB-15). */
  provider: string;
  projectId: string;
  /** realpath of the first observed `cwd`; fixed like `projectId`. */
  cwd: string;
  /** Derived from the project root and `cwd`; not a column. */
  relativeCwd: string;
  title: string | null;
  /** FB-57: the title the user gave the session in the hub; the top of the title precedence. */
  hubTitle: string | null;
  origin: Origin;
  /** The poll row's `kind` (interactive, background, …). */
  kind: string | null;
  state: SessionState;
  stateSince: number;
  waitingFor: string | null;
  activityKind: ActivityKind;
  activitySince: number;
  currentTool: string | null;
  live: boolean;
  pid: number | null;
  backgroundId: string | null;
  backgroundState: string | null;
  holder: Holder;
  endReason: EndReason | null;
  removedAt: number | null;
  firstSeenAt: number;
  startedAt: number | null;
  /** FB-113: when the conversation was first started; null or absent: not known. */
  createdAt?: number | null;
  lastActivityAt: number;
  lastHookAt: number | null;
  /** AD-58 mark (`turn_error`, open enum) or null; `alertAt` set with it. */
  alert: string | null;
  alertAt: number | null;
  /** FB-26: when the main agent's latest turn ended (working to idle); null before any. */
  lastTurnEndAt: number | null;
  /** FB-26: the turn end a hub client last showed (never moves back); null: none seen. */
  seenTurnEndAt: number | null;
  /**
   * FB-34: true once the session had a prompt, a turn or hub involvement; false when the hub saw
   * it start (`SessionStart`) and nothing has prompted it since; null when unknown (a row from
   * before migration 0019). A not-live session that is `false` is removed from the roster.
   */
  prompted: boolean | null;
  /**
   * AD-42/HL6 warning code (`continued_in_hub`, `second_writer`, open enum) or null; derived
   * by the roster from its host view and stored so clients and restarts see it.
   */
  warning: string | null;
  updatedAt: number;
}

/** The share fields of one `share_artifact` call (AD-45): metadata, never file content. */
export interface ShareFields {
  toolUseId: string;
  path: string;
  title: string;
  note: string | null;
}

export type ReconcileTrigger = "start" | "wake";
export type ReconcilePoll = "ok" | "failed" | "skipped";
