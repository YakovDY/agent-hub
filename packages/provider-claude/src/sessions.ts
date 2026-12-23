/**
 * Claude Code's session rules (AD-25): one synchronous `apply(signal) -> Change[]` that alone
 * defines the state of a Claude session. It implements the arch-epic transition table's poll
 * rows (P1–P9, X1, X2), hook rows H1–H15 (story 1.5; H15 `SessionEnd` and its tombstone,
 * story 1.7), membership, the activity table, the Swttch registry's `holder` / `origin`
 * (story 1.8), row R1 and the `agentsPoll` / `swttch` / `history` / `lastHookAt` health. E02
 * adds the session host rows HL1–HL5, P1′ and (story 4) HL6 with the derived `warning`
 * (`continued_in_hub`, `second_writer`).
 *
 * The sessions live in a plugin-private store (`ClaudeStore`, FB-49 P4b-2b). The core's shared
 * roster (window, removal, sweep, wire) learns about them only through `session.batch`, which
 * `finish` emits after each signal (`batch.ts`).
 *
 * Rows and hooks whose `cwd` is under no registered root (and whose `sessionId` is unknown)
 * are dropped here in the same tick: they are never stored, logged, evented, counted or kept,
 * beyond the realpath cache in `Membership` (AD-4).
 */

import type { SessionRecord } from "@agent-hub/contract";
import {
  activityKindOf,
  DEFAULT_HEALTH,
  deriveActivity,
  EffortLevel,
  type EndReason,
  type Health,
  type Holder,
  isAccountAlert,
  type Origin,
  type Session,
  SessionAlert,
  type SessionState,
  SessionWarning,
  toTime,
} from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { StoredOwnSession } from "@agent-hub/contract/provider/v2";
import {
  isInIgnoredFolder,
  type Membership,
  type Root,
} from "@agent-hub/core/internal/domain/membership";
import type { Logger } from "@agent-hub/platform/log";
import type { BackgroundTasksFrame } from "@agent-hub/session-host/protocol";
import { hostTellsPermissionMode } from "@agent-hub/session-host/protocol";
import { alertOfError, type ClaudeAccount } from "./account.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import {
  type BatchCallback,
  BatchEmitter,
  type BatchInput,
  type BatchMemory,
  type BatchOrigin,
  reportedTime,
} from "./batch.ts";
import { type HostView, type PluginRoute, steerOf } from "./control/message-router.ts";
import type { HookGapWatch } from "./hook-gap.ts";
import type { BackgroundItem, HookEventName } from "./hook-ingress/meta.ts";
import type { PermissionModes } from "./permission-modes.ts";
import type {
  HistoryHealthSignal,
  HookSignal,
  HostSignal,
  ModeSignal,
  PollSignal,
  ProbeSignal,
  RegistryRoute,
  RegistrySignal,
  Signal,
  TitleSignal,
} from "./signals.ts";
import { ClaudeStore, type TouchedSessions } from "./store.ts";

/** Two failed polls in a row set `agentsPoll` to `failing`; one success sets `ok`. */
export const FAILED_POLLS_TO_FAIL = 2;
/** X1: successful polls in a row that miss a live session before it is gone. */
export const MISSES_TO_GONE = 2;
/** X2: dead probe ticks in a row (while polls fail) before a live session is gone. */
export const DEAD_PROBES_TO_GONE = 2;
export const TITLE_MAX = 200;
const CENSUS_MAX = 32;
const STATUS_LOG_MAX = 32;
/** `closedToolIds` keeps the last this many `tool_use_id`s (H7 guard against late hooks). */
export const CLOSED_TOOL_IDS_MAX = 256;
/** `waitOwner` of a wait set by the main agent's hook. */
export const MAIN_AGENT = "main";

/** `Session.alert` set by rows A1 and A2 (AD-58). */
const TURN_ERROR = SessionAlert.turnError;

/** `endReason` values that make a gone session `ended` rather than `asleep`. */
const ENDED_REASONS: ReadonlySet<EndReason> = new Set(["clear", "logout", "prompt_input_exit"]);

const END_REASONS: ReadonlySet<string> = new Set<EndReason>([
  "clear",
  "resume",
  "logout",
  "prompt_input_exit",
  "other",
]);
/** H15: late hooks (H4) and poll rows (P2) of an ended process are ignored this long. */
export const END_TOMBSTONE_MS = 10_000;

/**
 * H15: the `SessionEnd` `reason` as an `EndReason`. The contract enum is closed, so a missing
 * or unknown value is `other` (every value outside the ended set already means asleep).
 */
export function endReasonOf(reason: string | undefined): EndReason {
  return reason !== undefined && END_REASONS.has(reason) ? (reason as EndReason) : "other";
}

/** An open tool call (H7), keyed by `tool_use_id` in `openTools`. */
export interface OpenTool {
  name: string;
  /** null for the main agent. */
  agentId: string | null;
  startedMono: number;
}

/** A bounded set that forgets its oldest member beyond `max` (`closedToolIds`). */
export class RecentIds {
  private readonly ids = new Set<string>();
  private readonly max: number;
  constructor(max = CLOSED_TOOL_IDS_MAX) {
    this.max = max;
  }
  has(id: string): boolean {
    return this.ids.has(id);
  }
  delete(id: string): void {
    this.ids.delete(id);
  }
  add(id: string): void {
    this.ids.delete(id);
    this.ids.add(id);
    if (this.ids.size > this.max) {
      const oldest = this.ids.values().next();
      if (!oldest.done) this.ids.delete(oldest.value);
    }
  }
  get size(): number {
    return this.ids.size;
  }
}

/** Per-session reducer state: the stored record plus Claude's memory-only fields. */
export interface ClaudeEntry {
  /** The plugin's copy of the session's persisted fields. */
  record: SessionRecord;
  /**
   * A plugin rule cleared the removal (FB-88: a host the hub expected, a second writer at work):
   * the next item sends `removed: false`. R1, the core's own move to working, needs no mark, and
   * a kept removal sends nothing. Cleared when emitted.
   */
  unremove: boolean;
  /**
   * FB-88: the start of a turn that ran while the host link was down; the next item sends it as
   * `workedAt` and the core clears a removal that is older. Cleared when emitted.
   */
  workedAt: number | null;
  /** Successful polls in a row that did not list the session (X1). */
  missCount: number;
  /** Probe ticks in a row with a dead PID while polls fail (X2). */
  probeDeadCount: number;
  /** Monotonic time of the last hook that changed `state` or `waitingFor`. */
  lastStateHookMono: number;
  /**
   * Set by `SessionEnd` (H15): until `untilMono`, late hooks are ignored (H4) and so are poll
   * rows with `pid` (P2). A null `pid` (never known) still guards H4.
   */
  tombstone: { pid: number | null; untilMono: number } | null;
  /** Open tool calls by `tool_use_id` (memory only); the activity tool comes from here. */
  openTools: Map<string, OpenTool>;
  /** The last `CLOSED_TOOL_IDS_MAX` closed `tool_use_id`s. */
  closedToolIds: RecentIds;
  /** Who a `waiting` state waits for: `main`, a subagent's `agent_id`, or null. */
  waitOwner: string | null;
  /** `prompt_id` of the last `Stop`/`StopFailure` (H6/H7 guard against late hooks). */
  lastStoppedPromptId: string | null;
  /** FB-95: `prompt_id` of the main agent's latest `UserPromptSubmit` (a late `StopFailure` of an earlier prompt is no news). */
  promptId: string | null;
  /** FB-95: the account alert a host turn's start cleared, put back by a local command (no model turn). */
  alertBeforeTurn: { alert: string; at: number | null } | null;
  /**
   * FB-27: the last main-agent hook says the turn is over (`Stop`/`StopFailure`); false when a later
   * hook says otherwise (a `PostToolUse` mid-turn proves nothing: kept narrow) or none was seen. A poll-only `input needed` wait is then the CLI's idle prompt, not a question.
   */
  hookIdle: boolean;
  /**
   * The hub sent `interrupt` (or `stop {interrupt}`) to the session's host since its last turn
   * started (memory only): an `error_during_execution` end is then the interrupt, not an
   * error (row A2 guard).
   */
  hubInterrupt: boolean;
  /**
   * E05 story 5: wall time of the last failed tool call of the main agent that was not an
   * interrupt (a `PostToolUseFailure`); null before one and after a restart (memory only, shown
   * on the wire as `toolErrorAt`).
   */
  toolErrorAt: number | null;
  /** FB-5: title sources other than the stored launch title (memory only, never stored). */
  titles: TitleSources;
  /** FB-72: the model of the transcript's latest assistant message (memory only, never stored). */
  modelRead: string | null;
  /** FB-72: the effort of the transcript's latest assistant row (memory only). */
  effortRead: string | null;
  /**
   * FB-110: the permission mode last told by the session's host, a switch of the hub or a
   * main-agent hook, whichever came last; null: not known. Kept in the plugin's storage.
   */
  permissionMode: string | null;
  /** FB-110: when the hub last switched the mode (monotonic ms, memory only). */
  modeSwitchedAt: number | null;
  /** FB-110: the mode held before that switch (memory only). */
  modeBefore: string | null;
  /** FB-110: the mode of the last hook not believed inside the window (memory only). */
  modeDropped: string | null;
  /**
   * FB-54: the main agent's pending background work by id (memory only, never stored); an idle
   * session with a non-empty set shows `waiting_background`. Empty after a restart until the
   * next hook.
   */
  background: Map<string, BackgroundEntry>;
  /** FB-54: when `background` last went from empty to non-empty (wall ms). */
  backgroundSince: number;
  /**
   * FB-80: the ids the host's SDK stream told ended (memory only): a hook read later does not
   * bring one back.
   */
  backgroundEnded: RecentIds;
  /**
   * FB-88 follow-up (memory only, never stored): the record's times before a process started on
   * a resting (not live) session, kept until the process does work. A process that starts and
   * ends with no work (the IDE plugin's short `claude` for an old tab) must not move
   * `lastActivityAt` (so the 24 h window and the list order) or `stateSince` (the sleep sweep):
   * `settleNoWork` writes them back when it ends. Dropped on the first work (the session turns
   * working or waiting, or a hook other than `SessionStart` or `SessionEnd` arrives) and on a
   * host link. After the end it stays with `ended: true` so a late `SessionEnd` of that process
   * (H4) does not move the time either. `firstSight`: the hub first saw the session through this
   * start (`source=resume`), so there are no times to restore: it leaves the roster like a
   * prompt-less ghost. Lost on a core restart: a process that started before it and
   * ends after leaves the stored (start) time, so the session may stay visible for up to the
   * window. That is the safe side: a session that worked is never hidden.
   */
  rest: {
    lastActivityAt: number;
    stateSince: number;
    state: SessionState;
    firstSight: boolean;
    ended: boolean;
    /** FB-110: the mode before the start. */
    permissionMode: string | null;
  } | null;
}

/**
 * FB-110: how long after a switch of the hub a hook that names another mode is not believed.
 * Hooks are asynchronous and carry no time of their own; `hook-shim/events.json` gives one 3 s to
 * arrive, so a later one was sent after the switch.
 */
export const LATE_HOOK_MS = 5_000;

/** FB-54: one pending background item of a session. */
export interface BackgroundEntry {
  id: string;
  kind: string;
  description: string;
  /** Epoch ms of the first signal that showed the item. */
  since: number;
  /** Epoch ms of a scheduled wake, else null. */
  wakeAt: number | null;
  /**
   * FB-80: epoch ms after which the item is over without any notice (a non-persistent monitor's
   * timeout, a one-shot wake's time); the sweep drops it `BACKGROUND_GRACE_MS` later. Null: never.
   */
  endsAt: number | null;
}

/** FB-80: how long past `endsAt` an item stays before the probe tick drops it. */
export const BACKGROUND_GRACE_MS = 60_000;

/** FB-54: most pending background items kept per session. */
const BACKGROUND_MAX = 32;

/** FB-80: most ids of stream-ended items remembered per session. */
const BACKGROUND_ENDED_MAX = 128;

/** FB-5: the memory-only title sources of one session; null = none seen. */
export interface TitleSources {
  /** Hook `session_title` (any hook but `SessionEnd`; Claude Code sends it on the first two). */
  hook: string | null;
  /** SDK `customTitle`: a rename or a title Claude Code generated. */
  custom: string | null;
}

/**
 * The best title: the user's hub title (FB-57), else SDK `customTitle`, else the stored hub
 * launch title (`record.title`), else the hook `session_title`; null when none (the client
 * shows a fallback).
 */
export function resolveTitle(
  record: Pick<SessionRecord, "title" | "hubTitle">,
  titles: TitleSources,
): string | null {
  return record.hubTitle ?? titles.custom ?? record.title ?? titles.hook ?? null;
}

/**
 * The batch origin of a signal. `hook:<event>`, `poll` and `registry` are what metrics sample
 * (`settle` ones count from the reconcile start while it runs); `probe` settles but is not
 * sampled, and the other kinds are not sampled at all: their waits count from `{kind, at}`.
 */
function originOf(signal: Signal): BatchOrigin {
  switch (signal.kind) {
    case "hook":
      return { source: `hook:${signal.event}`, at: toTime(signal.at.wall) };
    case "poll":
      return {
        source: "poll",
        at: toTime((signal.previousStartedAt ?? signal.startedAt).wall),
        settle: true,
      };
    case "registry":
      return { source: "registry", at: toTime((signal.eventAt ?? signal.at).wall), settle: true };
    case "probe":
      return { source: "probe", at: toTime(signal.at.wall), settle: true, sampled: false };
    case "host":
      return { source: "host", at: toTime(signal.at.wall), sampled: false };
    case "title":
      return { source: "title", at: toTime(signal.at.wall), sampled: false };
    case "mode":
      return { source: "host", at: toTime(signal.at.wall), sampled: false };
    case "pollFailed":
      return { source: "poll", at: toTime(signal.endedAt.wall), settle: true };
    case "historyHealth":
      return { source: "history", at: toTime(signal.at.wall), sampled: false };
  }
}

/** The origin of a change outside any signal (a launch expectation): not sampled. */
function hostOrigin(now: number): BatchOrigin {
  return { source: "host", at: toTime(now), sampled: false };
}

/** The wall time a signal was applied at (the store's clock). */
function wallOf(signal: Signal): number {
  switch (signal.kind) {
    case "poll":
    case "pollFailed":
      return signal.endedAt.wall;
    default:
      return signal.at.wall;
  }
}

/**
 * What applying a signal reports: the core's committed session changes (only when the emit
 * callback returns them: the test harness), the health, and the two kinds only Claude's signals
 * produce.
 */
export type Change =
  | {
      kind: "session";
      record: SessionRecord;
      session: Session;
      event: "added" | "updated" | "none";
    }
  | { kind: "health"; health: Health }
  | {
      kind: "removed";
      sessionId: string;
      projectId: string;
      reason: "user" | "aged_out";
    }
  /** H7 `AskUserQuestion`, H10, H11, H13: bring the next poll forward (debounced). */
  | { kind: "pollSoon" }
  /** An admitted hook (not dropped as outside): its top-level field names, for the census. */
  | { kind: "hookSeen"; event: HookEventName; fields: string[] };

export interface ClaudeSessionsOptions {
  /** Registered roots, read when a signal is applied (never cached across signals). */
  roots: () => readonly Root[];
  /** Placement of a `cwd` under the roots (the core's, so the realpath cache is shared). */
  membership: Membership;
  /** `historyDays` as ms: the store's lazy prune (the core's sweep rule). Default 90 days. */
  historyMs?: number;
  /**
   * Delivers a `session.batch` to the core (`ctx.emit` in production). It may return the core's
   * changes (tests apply the batch synchronously); production returns nothing.
   */
  emit: BatchCallback;
  isAlive: (pid: number) => boolean;
  hookGraceMs: number;
  /** H15 tombstone length (`endTombstoneMs`, default 10 000). */
  endTombstoneMs?: number;
  log?: Logger;
  /** FB-110: the stored permission modes; absent: modes are memory only (tests). */
  modes?: Pick<PermissionModes, "get" | "set">;
  /** Row P5′ (AD-55): the session has an open `question` attention request (late-bound). */
  hasOpenQuestion?: (sessionId: string) => boolean;
  /** The `no-hooks` rule (`hook-gap.ts`): fed by the poll and the admitted hooks. */
  hookGap?: HookGapWatch;
  /** FB-95: the account state hears how turns end (`account.ts`). */
  account?: Pick<ClaudeAccount, "turnFailed" | "turnEndedWell">;
}

/** `busy` → working, `waiting` → waiting, `idle` → idle; anything else is unknown (null). */
export function mapStatus(
  status: string | null | undefined,
  waitingFor: string | null | undefined,
): { state: SessionState; waitingFor: string | null } | null {
  switch (status) {
    case "busy":
      return { state: "working", waitingFor: null };
    case "waiting":
      return { state: "waiting", waitingFor: snakeCase(waitingFor) };
    case "idle":
      return { state: "idle", waitingFor: null };
    default:
      return null;
  }
}

/** `"permission prompt"` / `"permissionPrompt"` → `"permission_prompt"`; empty → null. */
export function snakeCase(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const snake = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return snake.length > 0 ? snake : null;
}

function titleOf(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, TITLE_MAX) : null;
}

/** A status value safe for the census and the log: at most 32 printable characters. */
function censusValue(status: string): string {
  const cut = status.slice(0, STATUS_LOG_MAX);
  return /^[\x20-\x7e]+$/.test(cut) ? cut : "(unprintable)";
}

/** FB-8: what a second writer's own hooks and poll row say about the session (memory only). */
interface WriterState {
  state: SessionState;
  waitingFor: string | null;
  since: number;
  tool: string | null;
  activitySince: number;
  /** Monotonic time of the last hook that changed the writer's state (poll grace, P6/P7). */
  lastHookMono: number;
  /** `prompt_id` of the writer's last `Stop`; its late prompt/tool hooks are dropped. */
  lastStoppedPromptId: string | null;
}

export class ClaudeSessions {
  private readonly options: ClaudeSessionsOptions;
  /** The reducer's sessions (plugin-private copies; the core's roster is fed by batches). */
  private readonly own: ClaudeStore<ClaudeEntry>;
  private readonly emitter: BatchEmitter;
  /** The origin of the signal being applied; `finish` stamps its batch with it. */
  private signalOrigin: BatchOrigin | null = null;
  /** The latest wall time a signal or load saw (stamps out-of-signal emits). */
  private lastNow = 0;
  private agentsPoll: Health["agentsPoll"] = "ok";
  private failedPolls = 0;
  private lastPollAt: number | null = null;
  /** Receive time (wall) of the last admitted hook. */
  private lastHookAt: number | null = null;
  private history: Health["history"] = "ok";
  private readonly unknownStatuses = new Set<string>();
  /** `health.swttch` as the last registry signal reported it. */
  private swttch: Health["swttch"] = DEFAULT_HEALTH.swttch;
  /** CLI PIDs of the last registry signal's admitted entries. */
  private registryPids = new Set<number>();
  /** `sessionId`s of the last registry signal's admitted entries. */
  private registrySessionIds = new Set<string>();
  /** The last registry signal's control routes (absent = every entry `missing`). */
  private registryRoutes: readonly RegistryRoute[] = [];
  /** Session hosts the launcher expects or that hold a session (E02 AD-43; memory only). */
  private readonly hostViews = new Map<string, HostView>();
  /** FB-8: the second writer's state per session; shown on the wire while the host is idle. */
  private readonly writerStates = new Map<string, WriterState>();

  constructor(options: ClaudeSessionsOptions) {
    this.options = options;
    this.emitter = new BatchEmitter(options.emit, options.log);
    this.own = new ClaudeStore<ClaudeEntry>({
      ...(options.historyMs === undefined ? {} : { historyMs: options.historyMs }),
      onDrop: (sessionId) => this.emitter.forget(sessionId),
    });
  }

  /**
   * Emits the batch of `ids` (a no-op for unknown ids and when nothing changed). Out-of-signal
   * callers pass an origin; a signal's own `finish` uses the signal's.
   */
  private emitIds(ids: Iterable<string>, now: number, origin: BatchOrigin): Change[] {
    this.lastNow = now;
    const inputs: BatchInput[] = [];
    for (const id of ids) {
      const entry = this.own.get(id);
      if (entry) inputs.push(this.inputOf(entry));
    }
    return this.emitter.emit(inputs, origin, { wall: now, mono: 0 });
  }

  /**
   * `sessions.resend` (P4b-3): the core could not apply these sessions' last items. Sends each
   * known session whole (as a first item, with the marks of the last item sent); unknown ids are
   * ignored. Not a signal: no observers run.
   */
  resend(ids: Iterable<string>, now: number): void {
    this.lastNow = now;
    const inputs: BatchInput[] = [];
    for (const id of ids) {
      const entry = this.own.get(id);
      if (!entry) continue;
      entry.record.warning = this.warningOf(entry.record);
      this.keepMode(entry);
      inputs.push(this.inputOf(entry));
    }
    const origin: BatchOrigin = { source: "resend", at: toTime(now), sampled: false };
    this.emitter.emit(inputs, origin, { wall: now, mono: 0 }, true);
  }

  /**
   * FB-110: writes a known mode down, and gives a session at rest the one written down. An
   * unknown mode of a running session erases nothing; `forgetMode` does.
   */
  private keepMode(entry: ClaudeEntry): void {
    const { sessionId, live } = entry.record;
    if (entry.permissionMode !== null) this.options.modes?.set(sessionId, entry.permissionMode);
    else if (!live) entry.permissionMode = this.options.modes?.get(sessionId) ?? null;
  }

  /** FB-110: another process runs the session: its mode is unknown until someone tells it. */
  private forgetMode(entry: ClaudeEntry): void {
    entry.permissionMode = null;
    entry.modeSwitchedAt = null;
    entry.modeDropped = null;
    this.options.modes?.set(entry.record.sessionId, null);
  }

  /** FB-110: a host holds the session or is expected to (not merely the hub launched it once). */
  private hostBound(record: SessionRecord): boolean {
    return record.holder === "host" || this.hostViews.has(record.sessionId);
  }

  /** FB-110: a linked host that reports its mode is the only source of it. */
  private hostTellsMode(sessionId: string): boolean {
    const view = this.hostViews.get(sessionId);
    return view?.linked === true && hostTellsPermissionMode(view.hostVersion);
  }

  private inputOf(entry: ClaudeEntry): BatchInput {
    const input: BatchInput = {
      record: entry.record,
      memory: this.memoryOf(entry),
      // The same rule `admit` was called with: the core places a first item by it.
      hubOwned: this.hostViews.has(entry.record.sessionId),
    };
    if (entry.unremove) input.unremove = true;
    if (entry.workedAt !== null) input.workedAt = entry.workedAt;
    input.accepted = () => {
      entry.unremove = false;
      entry.workedAt = null;
    };
    return input;
  }

  /**
   * One signal's end: the warning of every touched session (E02 story 4), then one batch with
   * exactly what changed since the last one. Returns what the emit callback returned.
   */
  private finish(touched: TouchedSessions<ClaudeEntry>, now: number): Change[] {
    this.lastNow = now;
    const inputs: BatchInput[] = [];
    for (const entry of touched.values()) {
      entry.record.warning = this.warningOf(entry.record);
      this.keepMode(entry);
      inputs.push(this.inputOf(entry));
    }
    const origin = this.signalOrigin ?? { source: "plugin", at: toTime(now), sampled: false };
    return this.emitter.emit(inputs, origin, { wall: now, mono: 0 });
  }

  /** The wire fields of a session that are memory, not stored, as the batch item carries them. */
  private memoryOf(entry: ClaudeEntry): BatchMemory {
    const { record } = entry;
    const wire = this.wireOf(record);
    const display: NonNullable<BatchMemory["display"]> = {
      title: entry.titles.custom ?? record.title ?? entry.titles.hook ?? null,
    };
    if (wire.state !== undefined) display.state = wire.state;
    if (wire.waitingFor !== undefined) display.waitingFor = wire.waitingFor;
    if (wire.stateSince !== undefined) display.stateSince = wire.stateSince;
    if (wire.activity !== undefined) display.activity = wire.activity;
    return {
      steer: wire.steer,
      toolErrorAt: wire.toolErrorAt ?? null,
      backgroundTasks: wire.backgroundTasks ?? [],
      warning: record.warning,
      display,
      model: entry.modelRead ? { value: entry.modelRead, displayName: entry.modelRead } : null,
      effort: EffortLevel.safeParse(entry.effortRead).data ?? null,
      permissionMode: entry.permissionMode,
    };
  }

  /** `session.removed`'s ignore rule (FB-50): the session lies inside an ignored folder of its project. */
  isIgnored(record: SessionRecord): boolean {
    if (record.origin === "hub" || record.holder === "host") return false;
    const root = this.options.roots().find((candidate) => candidate.projectId === record.projectId);
    return isInIgnoredFolder(record.relativeCwd, root?.ignoredFolders ?? []);
  }

  /**
   * Tests only: a field of the session's record was set directly and the core's copy was set
   * alike (a stored row's state): the next batch diffs from the record as it is now.
   */
  resync(sessionId: string): void {
    const entry = this.own.get(sessionId);
    if (entry) this.emitter.resync(entry.record);
  }

  /**
   * The registered projects changed (`projects.set`): the sessions of a project that is gone are
   * dropped from the store (its rows went with it; what is reported about them later lies outside
   * every root).
   */
  forgetProject(registered: readonly string[]): void {
    this.own.keepProjects(new Set(registered));
  }

  /**
   * Builds the store from the plugin's own stored sessions (`sessions.seed`, boot) and sends the
   * corrections as `load` batches. Memory-only fields start fresh. `now` starts the lazy prune.
   *
   * A live session stored with holder `host` whose host record is still open (`openHosts`, plugin storage)
   * keeps holder `host` with a held, unlinked host view (E02 story 3): `steer` says
   * `host_unreachable` until the host watcher links it (HL1), HL4 can end it, and it counts
   * against `maxHosts`. Any other stored `host` holder becomes `none`.
   *
   * `warning` (E02 story 4): `continued_in_hub` stays only for such a kept held view (its
   * host record has origin `continue`, or the stored warning says so); `second_writer` is
   * dropped and re-detected by HL6; every other session's warning is null.
   */
  load(
    rows: readonly StoredOwnSession[],
    now: number,
    openHosts: ReadonlyArray<{
      sessionId: string;
      hostPid: number;
      claudePid: number | null;
      origin?: "launch" | "continue";
    }> = [],
  ): void {
    const open = new Map(openHosts.map((row) => [row.sessionId, row]));
    this.own.at(now);
    const ids: string[] = [];
    for (const stored of rows) {
      const record = this.recordOfSeed(stored, now);
      if (record === null || this.own.get(record.sessionId) !== undefined) continue;
      const row = open.get(record.sessionId);
      const held = record.holder === "host" && record.live && row !== undefined;
      const holder: Holder = record.holder === "host" && !held ? "none" : record.holder;
      const entry = newEntry({ ...record, holder });
      // FB-110: the process of a running session may be a new one or have changed its mode
      // meanwhile: unknown until a hook or a host tells it.
      entry.permissionMode = record.live
        ? null
        : (this.options.modes?.get(record.sessionId) ?? null);
      this.own.add(entry);
      ids.push(record.sessionId);
      if (held && row !== undefined) {
        this.hostViews.set(record.sessionId, {
          ...newHostView(),
          held: true,
          projectId: record.projectId,
          hostPid: row.hostPid,
          claudePid: row.claudePid,
          continued: row.origin === "continue" || record.warning === SessionWarning.continuedInHub,
        });
      }
      // FB-88 / FB-27: `hookIdle` is memory only. A removed idle session that had hooks was
      // idle by its last hook; without this a restart would read the CLI's `input needed`
      // as work and clear the removal. Trade-off: a question first asked while the core was
      // down stays hidden until the next main-agent hook.
      if (record.removedAt !== null && record.state === "idle" && record.lastHookAt !== null) {
        entry.hookIdle = true;
      }
      entry.record.warning = this.warningOf(entry.record);
      this.emitter.seedRaw(record, entry.record);
    }
    // The load batch carries the holder correction and every session's memory.
    this.emitIds(ids, now, { source: "load", at: toTime(now), sampled: false });
  }

  /** A stored row as a full record; null when its `cwd` lies under no registered root any more. */
  private recordOfSeed(row: StoredOwnSession, now: number): SessionRecord | null {
    let projectId = row.projectId;
    let relativeCwd = row.relativeCwd;
    if (projectId === undefined || relativeCwd === undefined) {
      const place = this.options.membership.admit(row.cwd, this.options.roots(), false);
      if (!place) return null;
      projectId = place.projectId;
      relativeCwd = place.relativeCwd;
    }
    const activity = activityKindOf(row.state, row.currentTool ?? null);
    const lastActivityAt = Date.parse(row.lastActivityAt);
    return {
      sessionId: row.sessionId,
      provider: CLAUDE_PROVIDER,
      projectId,
      cwd: row.cwd,
      relativeCwd,
      title: row.title,
      hubTitle: null,
      origin: row.origin,
      kind: row.kind,
      state: row.state,
      stateSince: Date.parse(row.stateSince),
      waitingFor: row.waitingFor,
      activityKind: row.activityKind ?? activity.kind,
      activitySince:
        row.activitySince === undefined ? lastActivityAt : Date.parse(row.activitySince),
      currentTool: row.currentTool === undefined ? activity.tool : row.currentTool,
      live: row.live,
      pid: row.pid,
      backgroundId: row.backgroundId,
      backgroundState: row.backgroundState,
      holder: row.holder,
      endReason: row.endReason,
      removedAt: row.removedAt == null ? null : Date.parse(row.removedAt),
      firstSeenAt: Date.parse(row.firstSeenAt),
      startedAt: row.startedAt === null ? null : Date.parse(row.startedAt),
      ...(row.createdAt == null ? {} : { createdAt: Date.parse(row.createdAt) }),
      lastActivityAt,
      lastHookAt: row.lastHookAt == null ? null : Date.parse(row.lastHookAt),
      alert: row.alert,
      alertAt: row.alertAt === null ? null : Date.parse(row.alertAt),
      lastTurnEndAt: row.lastTurnEndAt === null ? null : Date.parse(row.lastTurnEndAt),
      seenTurnEndAt: null,
      prompted: row.prompted,
      warning: row.warning ?? null,
      updatedAt: now,
    };
  }

  /**
   * The hub is about to send `interrupt` (or `stop {interrupt}`) to the session's host: the
   * turn end that follows is not an error (row A2 guard). Call before the command is sent, the
   * result frame can follow within milliseconds. No change is emitted.
   */
  expectInterrupt(sessionId: string): void {
    const entry = this.own.get(sessionId);
    if (entry) entry.hubInterrupt = true;
  }

  /** Ids of the roster's Claude sessions; `liveOnly` keeps the live ones (FB-5 title reads). */
  sessionIds(liveOnly = false): string[] {
    const ids: string[] = [];
    for (const { record } of this.own.all()) {
      if (!liveOnly || record.live) ids.push(record.sessionId);
    }
    return ids;
  }

  /** The entry of a session (tests seed the fields later stories set). */
  entry(sessionId: string): ClaudeEntry | undefined {
    return this.own.get(sessionId);
  }

  /**
   * What Claude adds to the wire form of its sessions: the router's `steer` (AD-40) and, while
   * the second writer works or waits behind an idle host, its state (FB-8).
   */
  private wireOf(record: SessionRecord): Pick<Session, "steer"> & Partial<Session> {
    const w = this.writerOverlay(record);
    const own = this.own.get(record.sessionId);
    const titles = own?.titles;
    return {
      ...(titles && { title: resolveTitle(record, titles) }),
      toolErrorAt: own?.toolErrorAt == null ? null : toTime(own.toolErrorAt),
      ...(own && record.live && own.background.size > 0 && this.backgroundWire(own, record, w)),
      ...(w && {
        state: w.state,
        waitingFor: w.waitingFor,
        stateSince: toTime(w.since),
        activity: {
          ...activityKindOf(w.state, w.tool),
          since: toTime(w.activitySince),
        },
      }),
      steer: steerOf(
        record,
        this.hostViews.get(record.sessionId),
        this.registrySessionIds.has(record.sessionId),
        this.pluginRouteOf(record),
      ),
    };
  }

  /**
   * FB-54: the wire fields of a live session's pending background work: the list, and, while the
   * session is idle (the stored state, no second writer working), the `waiting_background`
   * activity. `since` is the later of the idle activity's start and the set's start.
   */
  private backgroundWire(
    own: ClaudeEntry,
    record: SessionRecord,
    writer: WriterState | null,
  ): Partial<Session> {
    const backgroundTasks = [...own.background.values()].map((item) => ({
      id: item.id,
      kind: item.kind,
      description: item.description,
      since: toTime(item.since),
      wakeAt: reportedTime(item.wakeAt),
    }));
    if (writer !== null || record.state !== "idle") return { backgroundTasks };
    return {
      backgroundTasks,
      activity: {
        ...activityKindOf("idle", null, true),
        since: toTime(Math.max(record.activitySince, own.backgroundSince)),
      },
    };
  }

  /**
   * FB-8: the second writer's state when it shows on the wire: a host-held session whose
   * stored state is `idle` and whose writer works or waits; else null (the host's state wins).
   */
  private writerOverlay(record: SessionRecord): WriterState | null {
    if (record.state !== "idle" || !this.hostHolds(record)) return null;
    if (this.hostViews.get(record.sessionId)?.secondWriterPid == null) return null;
    const w = this.writerStates.get(record.sessionId);
    return w && w.state !== "idle" ? w : null;
  }

  /**
   * The plugin control route of a plugin-held session (E02 story 5), found by the same rule as
   * `registryHolds` (the entry with the session's PID when known, else its `sessionId`), so
   * holder and route never disagree. Undefined when not plugin-held or no route is known.
   */
  pluginRoute(sessionId: string): PluginRoute | undefined {
    const entry = this.own.get(sessionId);
    return entry ? this.pluginRouteOf(entry.record) : undefined;
  }

  private pluginRouteOf(record: SessionRecord): PluginRoute | undefined {
    if (record.holder !== "plugin") return undefined;
    const found = this.registryRoutes.find((route) =>
      record.pid !== null ? route.pid === record.pid : route.sessionId === record.sessionId,
    );
    return found
      ? {
          state: found.state,
          actions: found.actions,
          version: found.version ?? null,
          pinned: found.pinned === true,
        }
      : undefined;
  }

  /**
   * FB-7 part 2 (take-over fallback): ends a plugin-held session whose CLI process `pid` is
   * dead, through the same path as a poll or probe finding it gone (X1/X2). Nothing happens
   * unless the session is live, plugin-held, its PID is that one (or unknown) and the process
   * is not alive: the hub never ends a session that still has a process.
   */
  endDeadPlugin(sessionId: string, pid: number, now: number): Change[] {
    this.own.at(now);
    const entry = this.own.get(sessionId);
    if (!entry?.record.live || entry.record.holder !== "plugin") return [];
    if (entry.record.pid !== null && entry.record.pid !== pid) return [];
    if (this.options.isAlive(pid)) return [];
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    this.own.touch(entry, touched, now);
    this.gone(entry, now);
    // As a probe finding the process gone (X2): not freshness-sampled, settles in a reconcile.
    this.signalOrigin = { source: "probe", at: toTime(now), settle: true, sampled: false };
    try {
      return this.finish(touched, now);
    } finally {
      this.signalOrigin = null;
    }
  }

  /** The last Swttch registry signal lists the session's id (continue guard, AD-42). */
  registryListed(sessionId: string): boolean {
    return this.registrySessionIds.has(sessionId);
  }

  /** Session hosts holding a session now (HL1 seen, no HL4 yet), linked or not. */
  heldHostCount(): number {
    let count = 0;
    for (const [sessionId, view] of this.hostViews) {
      if (view.held && this.own.get(sessionId)?.record.live) count += 1;
    }
    return count;
  }

  /** What the roster knows about the session's host, if anything. */
  hostView(sessionId: string): Readonly<HostView> | undefined {
    return this.hostViews.get(sessionId);
  }

  /**
   * The launcher is starting a host for `sessionId` (AD-41, AD-42): poll rows no longer give it
   * an origin or a title (P1′), and HL1 takes `title` (null for a continue: the session keeps
   * its own). No change is emitted.
   */
  expectHost(sessionId: string, launch: { title: string | null; projectId: string }): void {
    const view = this.hostViews.get(sessionId);
    if (view) {
      view.expected = true;
      view.title = launch.title;
      view.projectId = launch.projectId;
    } else {
      this.hostViews.set(sessionId, {
        ...newHostView(),
        expected: true,
        title: launch.title,
        projectId: launch.projectId,
      });
    }
    this.emitIds([sessionId], this.lastNow, hostOrigin(this.lastNow));
  }

  /** A launch that never reached HL1 gave up: forget the expectation. */
  forgetExpected(sessionId: string): void {
    const view = this.hostViews.get(sessionId);
    if (view && !view.held) this.hostViews.delete(sessionId);
    else if (view) view.expected = false;
    this.emitIds([sessionId], this.lastNow, hostOrigin(this.lastNow));
  }

  get health(): Health {
    return {
      ...DEFAULT_HEALTH,
      agentsPoll: this.agentsPoll,
      swttch: this.swttch,
      history: this.history,
      lastPollAt: this.lastPollAt === null ? null : toTime(this.lastPollAt),
      lastHookAt: this.lastHookAt === null ? null : toTime(this.lastHookAt),
    };
  }

  /** Receive time (wall ms) of the last admitted hook, or null before the first. */
  get lastHookWall(): number | null {
    return this.lastHookAt;
  }

  /** `status` values seen that the reducer does not map (for doctor, story 1.11). */
  get unknownStatusCensus(): string[] {
    return [...this.unknownStatuses];
  }

  /** True when any live session is working or waiting (busy poll cadence). */
  anyBusy(): boolean {
    for (const { record } of this.own.all()) {
      if (record.live && (record.state === "working" || record.state === "waiting")) return true;
      if (this.writerOverlay(record) !== null) return true;
    }
    return false;
  }

  /** PIDs of live sessions and of HL6 second writers, for the process probe. */
  livePids(): number[] {
    const pids: number[] = [];
    for (const { record } of this.own.all()) {
      if (record.live && record.pid !== null) pids.push(record.pid);
    }
    for (const view of this.hostViews.values()) {
      if (view.secondWriterPid !== null) pids.push(view.secondWriterPid);
    }
    return pids;
  }

  apply(signal: Signal): Change[] {
    this.signalOrigin = originOf(signal);
    this.own.at(wallOf(signal));
    try {
      return this.applySignal(signal);
    } finally {
      this.signalOrigin = null;
    }
  }

  private applySignal(signal: Signal): Change[] {
    switch (signal.kind) {
      case "host":
        return this.applyHost(signal);
      case "poll":
        return this.applyPoll(signal);
      case "pollFailed":
        return this.applyPollFailed();
      case "probe":
        return this.applyProbe(signal);
      case "hook":
        return this.applyHook(signal);
      case "registry":
        return this.applyRegistry(signal);
      case "historyHealth":
        return this.applyHistoryHealth(signal);
      case "title":
        return this.applyTitle(signal);
      case "mode":
        return this.applyMode(signal);
    }
  }

  // --- signals ---------------------------------------------------------------------------

  private applyPoll(signal: PollSignal): Change[] {
    const changes: Change[] = [];
    const now = signal.endedAt.wall;
    this.failedPolls = 0;
    this.lastPollAt = signal.startedAt.wall;
    if (this.agentsPoll !== "ok") {
      this.agentsPoll = "ok";
      changes.push({ kind: "health", health: this.health });
    }

    const touched: TouchedSessions<ClaudeEntry> = new Map();
    // HL6 first, on the raw rows: another process's rows of a host-held session never reach
    // P9's dedupe or `followRow`; they only count as listing the session (X1).
    const writers = this.pollSecondWriters(signal, touched);
    const admitted = this.admitRows(writers.rows);
    const listed = new Set<string>(writers.listed);

    for (const { row, sessionId, place } of admitted) {
      listed.add(sessionId);
      const entry = this.own.get(sessionId);
      if (!entry) {
        if (!place) continue;
        this.discover(sessionId, row, place, now, touched);
        this.watchRow(sessionId, row, false, signal.startedAt.mono);
        continue;
      }
      // P2: a late row of a process that ended (SessionEnd tombstone).
      if (
        entry.tombstone &&
        signal.startedAt.mono < entry.tombstone.untilMono &&
        entry.tombstone.pid !== null &&
        row.pid === entry.tombstone.pid
      ) {
        continue;
      }
      this.own.touch(entry, touched, now);
      if (!entry.record.live) {
        this.revive(entry, row, now);
        this.watchRow(sessionId, row, false, signal.startedAt.mono);
      } else this.refresh(entry, row, signal, now);
    }

    // X1: live sessions this successful poll did not list.
    for (const entry of this.own.all()) {
      const { record } = entry;
      if (!record.live || listed.has(record.sessionId)) continue;
      if (!(signal.startedAt.mono > entry.lastStateHookMono)) continue;
      this.own.touch(entry, touched, now);
      entry.missCount += 1;
      const dead = record.pid !== null && !this.options.isAlive(record.pid);
      if (entry.missCount >= MISSES_TO_GONE || dead) this.gone(entry, now);
    }

    this.settleDroppedModes(signal.endedAt.mono, now, touched);
    changes.push(...this.finish(touched, now));
    this.options.hookGap?.evaluate(signal.endedAt.mono, (id) => this.hookGapTracked(id));
    return changes;
  }

  /**
   * The `no-hooks` rule counts only live sessions whose hooks are expected here: not a hub-hosted
   * one (its hooks may take another path) and none inside an ignored folder (dropped on purpose).
   */
  private hookGapTracked(sessionId: string): boolean {
    const entry = this.own.get(sessionId);
    if (!entry?.record.live) return false;
    const { record } = entry;
    if (record.origin === "hub" || record.holder === "host" || this.hostViews.has(sessionId)) {
      return false;
    }
    return !this.isIgnored(record);
  }

  /** Feeds one poll row to the `no-hooks` rule; `becameBusy` only from `refresh`. */
  private watchRow(sessionId: string, row: AgentRow, becameBusy: boolean, at: number): void {
    const gap = this.options.hookGap;
    if (!gap) return;
    const state = this.mapRow(row)?.state;
    if (state === undefined) return;
    gap.polled(sessionId, state === "working", becameBusy, at);
  }

  /** A failed poll changes no session (failed polls never count as misses). */
  private applyPollFailed(): Change[] {
    this.failedPolls += 1;
    if (this.failedPolls >= FAILED_POLLS_TO_FAIL && this.agentsPoll !== "failing") {
      this.agentsPoll = "failing";
      for (const entry of this.own.all()) entry.probeDeadCount = 0;
      return [{ kind: "health", health: this.health }];
    }
    return [];
  }

  private applyProbe(signal: ProbeSignal): Change[] {
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    const now = signal.at.wall;
    for (const entry of this.own.all()) {
      const { record } = entry;
      if (!record.live || record.pid === null) continue;
      const alive = signal.alive.get(record.pid);
      if (alive === undefined) continue;
      if (this.agentsPoll !== "failing" || alive) {
        entry.probeDeadCount = 0;
        continue;
      }
      // X2: polls fail, so absence comes from the probe alone.
      entry.probeDeadCount += 1;
      if (entry.probeDeadCount >= DEAD_PROBES_TO_GONE) {
        this.own.touch(entry, touched, now);
        this.gone(entry, now);
      }
    }
    // FB-80: a timed-out monitor (or a fired one-shot wake) leaves the background set.
    for (const entry of this.own.all()) {
      if (entry.background.size === 0) continue;
      this.own.touch(entry, touched, now);
      this.expireBackground(entry, now);
    }
    // HL6: a second writer whose process is dead at this tick is gone.
    for (const [sessionId, view] of this.hostViews) {
      if (view.secondWriterPid === null) continue;
      if (signal.alive.get(view.secondWriterPid) !== false) continue;
      const entry = this.own.get(sessionId);
      if (entry) this.own.touch(entry, touched, now);
      this.clearSecondWriter(sessionId, view, "probe");
    }
    this.settleDroppedModes(signal.at.mono, now, touched);
    return this.finish(touched, now);
  }

  /**
   * The registry's full state: `holder` (and the `origin` upgrade) of every known session
   * follows it, and `health.swttch` takes its value. Idempotent: when nothing differs, nothing
   * changes and nothing is emitted.
   */
  private applyRegistry(signal: RegistrySignal): Change[] {
    const changes: Change[] = [];
    const now = signal.at.wall;
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    const sessionIds = new Set(signal.entries.map((entry) => entry.sessionId));
    // `steer.continue` of a not-live session follows whether the registry lists it (AD-42),
    // and `steer` of a plugin-held session follows its route (story 2.5): touch those before
    // the sets change, so the wire diff sees it.
    for (const entry of this.own.all()) {
      const { sessionId, holder } = entry.record;
      if (
        holder === "plugin" ||
        this.registrySessionIds.has(sessionId) !== sessionIds.has(sessionId)
      ) {
        this.own.touch(entry, touched, now);
      }
    }
    this.registryPids = new Set(signal.entries.map((entry) => entry.pid));
    this.registrySessionIds = sessionIds;
    this.registryRoutes = signal.routes ?? [];
    if (this.swttch !== signal.swttch) {
      this.swttch = signal.swttch;
      changes.push({ kind: "health", health: this.health });
    }
    for (const entry of this.own.all()) {
      const { record } = entry;
      const holder = this.holderOf(record);
      if (record.holder === holder && record.origin === this.registryOrigin(record)) continue;
      this.own.touch(entry, touched, now);
      this.followRegistry(record);
    }
    changes.push(...this.finish(touched, now));
    return changes;
  }

  /**
   * A live session is held by the plugin when a registry entry names its PID (or, while its
   * PID is unknown, its `sessionId`). `background` sessions never are; a `hub` session is once
   * no host holds it (FB-7: PhpStorm took it over through the host's `release`).
   */
  private registryHolds(record: SessionRecord): boolean {
    if (!record.live || record.origin === "background") return false;
    if (this.hostHolds(record)) return false;
    return record.pid !== null
      ? this.registryPids.has(record.pid)
      : this.registrySessionIds.has(record.sessionId);
  }

  /** The origin the registry implies: `unknown` and `cli` become `plugin` while it holds. */
  private registryOrigin(record: SessionRecord): Origin {
    if ((record.origin === "unknown" || record.origin === "cli") && this.registryHolds(record)) {
      return "plugin";
    }
    return record.origin;
  }

  /**
   * A session whose host link is down went not-live by a poll, probe or hook row: its host is
   * gone with it, so forget the view (else it would keep counting against `maxHosts` and a
   * later revival would show holder host). A linked host still reports HL4 itself. Either
   * way the HL6 second writer is forgotten: the session's liveness ended.
   */
  private dropUnlinkedHostView(sessionId: string): void {
    const view = this.hostViews.get(sessionId);
    this.writerStates.delete(sessionId);
    if (view?.held && !view.linked) this.hostViews.delete(sessionId);
    else if (view) view.secondWriterPid = null;
  }

  /**
   * `Session.warning` (AD-42, HL6), derived from the host view: `second_writer` while another
   * live process runs a host-held session, else `continued_in_hub` for a plugin-origin session
   * a continue host holds, else null. Recomputed in `finish` for every touched session.
   */
  private warningOf(record: SessionRecord): string | null {
    if (!this.hostHolds(record)) return null;
    const view = this.hostViews.get(record.sessionId);
    if (!view) return null;
    if (view.secondWriterPid !== null) return SessionWarning.secondWriter;
    if (view.continued && record.origin === "plugin") return SessionWarning.continuedInHub;
    return null;
  }

  /**
   * HL6's reference PID of a host-held session: the host's CLI (`claudePid`), else the
   * session's PID; null when the host does not hold it or neither is known (the first hook's
   * PID is then adopted as before).
   */
  private referencePid(record: SessionRecord): number | null {
    if (!this.hostHolds(record)) return null;
    return this.hostViews.get(record.sessionId)?.claudePid ?? record.pid;
  }

  /**
   * The PID of the session's `claude` CLI, whose children are the tools (E04 AD-63): the host's
   * CLI when a hub host holds the session, else the PID the session was last seen with; null
   * when neither is known.
   */
  cliPid(sessionId: string): number | null {
    const record = this.entry(sessionId)?.record;
    if (!record) return null;
    return this.referencePid(record) ?? record.pid;
  }

  private setSecondWriter(
    sessionId: string,
    view: HostView,
    pid: number,
    mono: number,
    now: number,
  ): void {
    if (view.secondWriterPid === pid) return;
    // FB-88 follow-up: merely attaching is not work and keeps a removal; the writer turning
    // working or waiting clears it (`setWriterState`).
    view.secondWriterPid = pid;
    view.secondWriterAtMono = mono;
    this.writerStates.set(sessionId, {
      state: "idle",
      waitingFor: null,
      since: now,
      tool: null,
      activitySince: now,
      lastHookMono: Number.NEGATIVE_INFINITY,
      lastStoppedPromptId: null,
    });
    this.options.log?.warn("second_writer_seen", { sessionId });
  }

  private clearSecondWriter(sessionId: string, view: HostView, by: string): void {
    if (view.secondWriterPid === null) return;
    view.secondWriterPid = null;
    this.writerStates.delete(sessionId);
    this.options.log?.info("second_writer_gone", { sessionId, by });
  }

  /** FB-8: move the writer's state; `since` follows a state change, the activity a kind/tool one. */
  private setWriterState(
    sessionId: string,
    state: SessionState,
    waitingFor: string | null,
    tool: string | null,
    now: number,
  ): boolean {
    const w = this.writerStates.get(sessionId);
    if (!w) return false;
    if (state === "working" || state === "waiting") {
      const entry = this.own.get(sessionId);
      if (entry) clearRemoval(entry);
    }
    const next = state === "waiting" ? waitingFor : null;
    const before = activityKindOf(w.state, w.tool);
    const after = activityKindOf(state, tool);
    const changed = state !== w.state || next !== w.waitingFor;
    if (state !== w.state) w.since = now;
    if (before.kind !== after.kind || before.tool !== after.tool) w.activitySince = now;
    w.state = state;
    w.waitingFor = next;
    w.tool = tool;
    return changed;
  }

  /** FB-8: a main-agent hook of the second writer (Design Notes rows). */
  private writerHook(sessionId: string, signal: HookSignal): void {
    const { meta, at } = signal;
    const now = at.wall;
    const w = this.writerStates.get(sessionId);
    if (!w) return;
    const set = (state: SessionState, waitingFor: string | null, tool: string | null) => {
      if (this.setWriterState(sessionId, state, waitingFor, tool, now)) w.lastHookMono = at.mono;
    };
    const stale = meta.prompt_id !== undefined && meta.prompt_id === w.lastStoppedPromptId;
    switch (signal.event) {
      case "SessionStart":
        set("idle", null, null);
        break;
      case "UserPromptSubmit":
        if (!stale) set("working", null, null);
        break;
      case "PreToolUse":
        if (stale) break;
        if (meta.tool_name === "AskUserQuestion") set("waiting", "question", meta.tool_name);
        else set("working", null, meta.tool_name ?? null);
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied": {
        const own = this.own.get(sessionId);
        if (
          own &&
          !stale &&
          meta.agent_id === undefined &&
          signal.event === "PostToolUseFailure" &&
          signal.subagent?.isInterrupt !== true
        ) {
          own.toolErrorAt = now;
        }
        set("working", null, null);
        break;
      }
      case "PermissionRequest":
        set(
          "waiting",
          meta.tool_name === "AskUserQuestion" ? "question" : "permission_prompt",
          meta.tool_name ?? null,
        );
        break;
      case "Notification":
        if (meta.notification_type === "permission_prompt") {
          set("waiting", "permission_prompt", w.tool);
        } else if (meta.notification_type === "idle_prompt") {
          set("idle", null, null);
        }
        break;
      case "Stop":
      case "StopFailure":
        if (meta.prompt_id !== undefined) w.lastStoppedPromptId = meta.prompt_id;
        set("idle", null, null);
        break;
      default:
        break;
    }
  }

  /** FB-8: the writer's own poll row, under the same grace rule as P6/P7. */
  private writerRow(sessionId: string, row: AgentRow, signal: PollSignal): void {
    const w = this.writerStates.get(sessionId);
    if (!w) return;
    const mapped = this.mapRow(row);
    if (!mapped) return;
    if (signal.startedAt.mono < w.lastHookMono + this.options.hookGraceMs) return;
    if (mapped.state === w.state) {
      // P5: the poll agrees; it may only refine `waitingFor` (`input_needed` keeps `question`).
      const coarser = w.waitingFor === "question" && mapped.waitingFor === "input_needed";
      if (w.state === "waiting" && mapped.waitingFor !== null && !coarser) {
        w.waitingFor = mapped.waitingFor;
      }
      return;
    }
    this.setWriterState(sessionId, mapped.state, mapped.waitingFor, null, signal.endedAt.wall);
  }

  /**
   * HL6 on a poll (raw rows, before P9). For a host-held session with a reference PID, a row
   * of another PID is that process's: when alive it is (or stays) the second writer, and it
   * never reaches `admitRows`/`followRow`, so the session's `pid` and state follow the host.
   * A second writer seen before this poll started and not listed by it is gone. Returns the
   * rows to admit and the sessions such foreign rows listed (no X1 miss for them).
   */
  private pollSecondWriters(
    signal: PollSignal,
    touched: TouchedSessions<ClaudeEntry>,
  ): { rows: AgentRow[]; listed: Set<string> } {
    const now = signal.endedAt.wall;
    const rows: AgentRow[] = [];
    const listed = new Set<string>();
    const foreign = new Map<string, number[]>();
    const foreignRows = new Map<string, AgentRow>();
    for (const row of signal.rows) {
      const sessionId = row.sessionId;
      const entry = typeof sessionId === "string" ? this.own.get(sessionId) : undefined;
      const reference = entry ? this.referencePid(entry.record) : null;
      if (
        entry === undefined ||
        reference === null ||
        typeof row.pid !== "number" ||
        row.pid === reference
      ) {
        rows.push(row);
        continue;
      }
      const { sessionId: id } = entry.record;
      listed.add(id);
      const pids = foreign.get(id) ?? [];
      if (this.options.isAlive(row.pid)) {
        pids.push(row.pid);
        foreignRows.set(`${id}:${row.pid}`, row);
      }
      foreign.set(id, pids);
    }
    for (const [sessionId, view] of this.hostViews) {
      const entry = this.own.get(sessionId);
      if (!entry || !this.hostHolds(entry.record)) continue;
      const pids = foreign.get(sessionId) ?? [];
      const current = view.secondWriterPid;
      if (current !== null && pids.includes(current)) {
        this.own.touch(entry, touched, now);
        const row = foreignRows.get(`${sessionId}:${current}`);
        if (row) this.writerRow(sessionId, row, signal);
        continue;
      }
      const next = pids[0];
      if (next !== undefined) {
        this.own.touch(entry, touched, now);
        this.setSecondWriter(sessionId, view, next, signal.startedAt.mono, now);
        const row = foreignRows.get(`${sessionId}:${next}`);
        if (row) this.writerRow(sessionId, row, signal);
      } else if (current !== null && signal.startedAt.mono > view.secondWriterAtMono) {
        this.own.touch(entry, touched, now);
        this.clearSecondWriter(sessionId, view, "poll");
      }
    }
    return { rows, listed };
  }

  /**
   * HL6 on a hook: a hook of a host-held session whose header PID is known and differs from
   * the reference PID comes from another process. Its `SessionStart` (PID alive) makes that
   * process the second writer (so does any other hook of a live PID while none is set), its
   * `SessionEnd` ends it. Its hooks never change the record's `pid`, `live` or `state` (the
   * record follows the host); its main-agent hooks feed `writerStates`, which the wire shows
   * while the host is idle (FB-8). True when handled.
   */
  private foreignHook(entry: ClaudeEntry, signal: HookSignal): boolean {
    const { record } = entry;
    const reference = this.referencePid(record);
    if (reference === null || signal.pid === null || signal.pid === reference) return false;
    const view = this.hostViews.get(record.sessionId);
    if (!view) return false;
    const adopt =
      signal.event === "SessionStart" ||
      (signal.event !== "SessionEnd" && view.secondWriterPid === null);
    if (adopt && this.pidAlive(signal.pid)) {
      this.setSecondWriter(record.sessionId, view, signal.pid, signal.at.mono, signal.at.wall);
    }
    if (signal.event === "SessionEnd") {
      if (view.secondWriterPid === signal.pid) {
        this.clearSecondWriter(record.sessionId, view, "session_end");
      }
    } else if (view.secondWriterPid === signal.pid && signal.meta.agent_id === undefined) {
      this.writerHook(record.sessionId, signal);
    }
    record.lastActivityAt = signal.at.wall;
    record.lastHookAt = signal.at.wall;
    return true;
  }

  /** A live session whose host said `ready` (HL1) and has not ended (HL4). */
  private hostHolds(record: SessionRecord): boolean {
    return record.live && this.hostViews.get(record.sessionId)?.held === true;
  }

  /** `host` while a session host holds it, else the registry's `plugin`, else `none`. */
  private holderOf(record: SessionRecord): Holder {
    if (this.hostHolds(record)) return "host";
    return this.registryHolds(record) ? "plugin" : "none";
  }

  /**
   * One rule for the registry signal, P1, P3/P4, the hook and the host rows: `holder` follows
   * the host view and the registry, and `origin` is upgraded to `plugin` while the registry
   * holds (never downgraded).
   */
  private followRegistry(record: SessionRecord): void {
    record.origin = this.registryOrigin(record);
    record.holder = this.holderOf(record);
  }

  /** FB-5: SDK title sources of a known session; a changed resolved title events `updated`. */
  private applyTitle(signal: TitleSignal): Change[] {
    const entry = this.own.get(signal.sessionId);
    if (!entry) return [];
    const custom = titleOf(signal.customTitle);
    const model = signal.model === undefined ? entry.modelRead : signal.model;
    const effort = signal.effort === undefined ? entry.effortRead : signal.effort;
    // FB-113: the first value stays; a resume appends to the same transcript.
    const createdAt = entry.record.createdAt == null ? signal.createdAt : undefined;
    if (
      createdAt === undefined &&
      entry.titles.custom === custom &&
      entry.modelRead === model &&
      entry.effortRead === effort
    ) {
      return [];
    }
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    const now = signal.at.wall;
    this.own.touch(entry, touched, now);
    if (createdAt !== undefined) entry.record.createdAt = createdAt;
    entry.titles.custom = custom;
    entry.modelRead = model;
    entry.effortRead = effort;
    return this.finish(touched, now);
  }

  /** FB-110: a mode the host told, or one the hub's own switch applied. */
  private applyMode(signal: ModeSignal): Change[] {
    const entry = this.own.get(signal.sessionId);
    if (!entry) return [];
    if (signal.switched) {
      entry.modeSwitchedAt = signal.at.mono;
      entry.modeDropped = null;
      // A repeated switch to the mode already held keeps what was there before it.
      if (signal.mode !== entry.permissionMode) entry.modeBefore = entry.permissionMode;
    }
    if (entry.permissionMode === signal.mode) return [];
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    const now = signal.at.wall;
    this.own.touch(entry, touched, now);
    entry.permissionMode = signal.mode;
    // Unknown erases the written one too: it is no longer true.
    if (signal.mode === null) this.options.modes?.set(entry.record.sessionId, null);
    return this.finish(touched, now);
  }

  /**
   * The hook title of a session whose stored title is empty: it is held here only, so history
   * and conversation reads carry it to the hub (FB-94). Never an SDK source.
   */
  heldTitle(sessionId: string): string | null {
    const entry = this.own.get(sessionId);
    return entry && entry.record.title === null ? entry.titles.hook : null;
  }

  /** The folders sessions of this project ran in. */
  foldersOf(projectId: string): string[] {
    const folders = new Set<string>();
    for (const { record } of this.own.all()) {
      if (record.projectId === projectId) folders.add(record.cwd);
    }
    return [...folders].sort();
  }

  /** `health.history` follows the last history read; a change is published once per flip. */
  private applyHistoryHealth(signal: HistoryHealthSignal): Change[] {
    const next: Health["history"] = signal.ok ? "ok" : "failing";
    if (next === this.history) return [];
    this.history = next;
    return [{ kind: "health", health: this.health }];
  }

  // --- session hosts (E02 rows HL1–HL4) ----------------------------------------------------

  /**
   * One frame from a session host's link. HL1 `ready`: the host holds the session (created
   * when unknown). HL2 `state` and HL3 `turn` follow the host for a host-held session (they
   * count as state hooks for the poll grace). HL4 `exiting` or the link lost with the host
   * gone: nothing holds it, not live, asleep, the CLI PID tombstoned. A link lost with the host
   * alive only makes `steer` say `host_unreachable`.
   */
  private applyHost(signal: HostSignal): Change[] {
    if (signal.sessionId.includes(":")) return [];
    const { sessionId, frame, at } = signal;
    const now = at.wall;
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    const entry = this.own.get(sessionId);
    switch (frame.t) {
      case "ready":
        this.hostReady(sessionId, frame, signal, touched);
        break;
      case "state": {
        if (!entry || !this.hostHolds(entry.record)) break;
        this.own.touch(entry, touched, now);
        const state = frame.state === "starting" ? "idle" : frame.state;
        this.setState(entry, state, frame.waitingFor, now);
        if (state === "waiting") entry.waitOwner = MAIN_AGENT;
        entry.lastStateHookMono = at.mono;
        entry.record.lastActivityAt = now;
        break;
      }
      case "turn": {
        if (!entry || !this.hostHolds(entry.record)) break;
        this.own.touch(entry, touched, now);
        if (frame.phase === "ended") {
          // HL3: an interrupted turn sends no Stop or PostToolUse; the host's result ends it.
          entry.openTools.clear();
          this.setState(entry, "idle", null, now);
          // A2: an error end other than an interrupt marks the session; the hub's own
          // interrupt ends the turn with `error_during_execution`.
          const interrupted =
            frame.resultSubtype === "interrupted" ||
            (entry.hubInterrupt && frame.resultSubtype === "error_during_execution");
          if (frame.isError === true && !interrupted) {
            const alert = alertOfError(frame.errorKind);
            this.setAlert(entry, alert, now);
            this.options.account?.turnFailed(alert);
          } else if (frame.isError === false && frame.numTurns === 0) {
            // A local slash command: no model turn, so it proves nothing about the sign-in. The
            // alert its start cleared comes back.
            const before = entry.alertBeforeTurn;
            if (before !== null && entry.record.alert === null) {
              entry.record.alert = before.alert;
              entry.record.alertAt = before.at ?? now;
            }
          } else if (frame.isError === false) {
            this.turnEndedWell(entry, touched, now);
          }
          entry.alertBeforeTurn = null;
          entry.hubInterrupt = false;
        } else {
          // A3: a new turn clears the mark and the interrupt guard.
          const { alert, alertAt } = entry.record;
          entry.alertBeforeTurn = isAccountAlert(alert)
            ? { alert: alert as string, at: alertAt }
            : null;
          this.setAlert(entry, null, now);
          entry.hubInterrupt = false;
          if (entry.record.state !== "waiting") this.setState(entry, "working", null, now);
        }
        entry.lastStateHookMono = at.mono;
        entry.record.lastActivityAt = now;
        break;
      }
      case "background_tasks": {
        if (!entry || !this.hostHolds(entry.record)) break;
        this.own.touch(entry, touched, now);
        this.streamBackground(entry, frame, now);
        break;
      }
      case "exiting":
        this.hostEnded(sessionId, signal, touched);
        break;
      case "link_lost": {
        if (!frame.hostAlive) {
          this.hostEnded(sessionId, signal, touched);
          break;
        }
        const view = this.hostViews.get(sessionId);
        if (!view) break;
        if (entry) this.own.touch(entry, touched, now);
        view.linked = false;
        break;
      }
    }
    return this.finish(touched, now);
  }

  /** HL1: the host said `ready` (on every new link). */
  private hostReady(
    sessionId: string,
    frame: Extract<HostSignal["frame"], { t: "ready" }>,
    signal: HostSignal,
    touched: TouchedSessions<ClaudeEntry>,
  ): void {
    const { at } = signal;
    const now = at.wall;
    let entry = this.own.get(sessionId);
    const isNew = entry === undefined;
    if (entry) {
      this.own.touch(entry, touched, now);
    } else {
      // FB-50: a hub-launched or continued session is never ignored.
      const place = this.options.membership.admit(frame.cwd, this.options.roots(), false);
      if (!place) return;
      entry = this.createFromHost(sessionId, place, now);
      touched.set(sessionId, entry);
    }
    const view: HostView = this.hostViews.get(sessionId) ?? newHostView();
    // FB-88: read before the reset; a launch or continue through the hub clears a removal.
    const launchedByHub = view.expected;
    view.held = true;
    view.linked = true;
    view.expected = false;
    view.hostPid = frame.pid;
    view.claudePid = frame.claudePid;
    view.continued = frame.origin === "continue";
    view.hostVersion = frame.hostVersion;
    this.hostViews.set(sessionId, view);
    // FB-110: a host that reports its mode is believed, "not known" included. An older one only
    // names the launch's mode: right for the process just started, maybe stale on a relink.
    if (hostTellsPermissionMode(frame.hostVersion) || launchedByHub) {
      if (frame.permissionMode === null) this.forgetMode(entry);
      else entry.permissionMode = frame.permissionMode;
    }

    const { record } = entry;
    record.prompted = true; // FB-34: a hub-hosted or continued session is never a ghost
    entry.rest = null; // a hosted session keeps its times (FB-88 follow-up)
    const wasLive = record.live;
    // A revived session's stored PID is its last, gone process: without the host's CLI PID
    // the first hook's PID is adopted (HL6 must not take the host's own CLI for a second one).
    if (!wasLive && frame.claudePid === null) record.pid = null;
    record.live = true;
    // FB-88: the user's removal holds until the session really works again. A relink of a
    // still-running idle host (after a core restart) is not that. A launch or continue through
    // the hub, or a turn that started after the removal (a background wake-up while the link
    // was down), clears it; a working or waiting frame clears it through R1 in `setState`.
    // Only the core knows when the user removed it, so the turn's start goes out as `workedAt`.
    if (launchedByHub) clearRemoval(entry);
    else if (frame.lastTurn !== null) entry.workedAt = Date.parse(frame.lastTurn.startedAt);
    if (entry.workedAt !== null && record.removedAt !== null && entry.workedAt > record.removedAt) {
      record.removedAt = null;
    }
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    if (frame.claudePid !== null && frame.claudePid !== record.pid) {
      record.pid = frame.claudePid;
      record.startedAt = Date.parse(frame.startedAt);
    }
    if (frame.origin === "launch" && (record.origin === "unknown" || record.origin === "cli")) {
      record.origin = "hub";
    }
    if (view.title !== null) record.title = view.title;
    if (frame.pending.length > 0) {
      const question = frame.pending.some((request) => request.toolName === "AskUserQuestion");
      this.setState(entry, "waiting", question ? "question" : "permission_prompt", now);
      entry.waitOwner = MAIN_AGENT;
    } else if (frame.state === "starting") {
      this.setState(entry, "idle", null, now);
    } else {
      this.setState(entry, frame.state, frame.waitingFor, now);
      if (frame.state === "waiting") entry.waitOwner = MAIN_AGENT;
    }
    entry.lastStateHookMono = at.mono;
    // HL1 repeats on every relink (restart, HL5, wake re-read): only a new or revived session
    // is activity; a state change moves `lastActivityAt` in `setState`.
    if (isNew || !wasLive) record.lastActivityAt = now;
    this.followRegistry(record);
  }

  /** HL4: the host is gone; the CLI with it (a later poll or hook may revive the session). */
  private hostEnded(
    sessionId: string,
    signal: HostSignal,
    touched: TouchedSessions<ClaudeEntry>,
  ): void {
    const entry = this.own.get(sessionId);
    const view = this.hostViews.get(sessionId);
    if (entry && (entry.record.holder === "host" || view?.held)) {
      this.own.touch(entry, touched, signal.at.wall);
    }
    this.hostViews.delete(sessionId);
    this.writerStates.delete(sessionId);
    if (!entry || !touched.has(sessionId)) return;
    const { record } = entry;
    const now = signal.at.wall;
    const pid = record.pid ?? view?.claudePid ?? null;
    record.holder = "none";
    record.live = false;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    entry.background.clear();
    this.setState(entry, "asleep", null, now);
    entry.tombstone = {
      pid,
      untilMono: signal.at.mono + (this.options.endTombstoneMs ?? END_TOMBSTONE_MS),
    };
  }

  /** HL1 on an unknown session: live and idle under its project, origin set by the caller. */
  private createFromHost(
    sessionId: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
  ): ClaudeEntry {
    const activity = deriveActivity("idle", null, null, now);
    const record: SessionRecord = {
      sessionId,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: null,
      hubTitle: null,
      origin: "unknown",
      kind: null,
      state: "idle",
      stateSince: now,
      waitingFor: null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: null,
      backgroundId: null,
      provider: CLAUDE_PROVIDER,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: null,
      lastActivityAt: now,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      lastTurnEndAt: null,
      seenTurnEndAt: null,
      prompted: true,
      warning: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.own.add(entry);
    return entry;
  }

  // --- hooks -----------------------------------------------------------------------------

  /**
   * One hook (rows H1–H15). Order: known session, else membership (an outside hook is dropped
   * with no trace) → H1/H2 for `SessionStart` → the H3/H4/H5 guards → the event's row →
   * `lastActivityAt`/`lastHookAt`/title → activity. Every admitted hook yields `hookSeen`.
   */
  private applyHook(signal: HookSignal): Change[] {
    if (signal.meta.session_id.includes(":")) return [];
    const { meta, event, at } = signal;
    const now = at.wall;
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    let entry = this.own.get(meta.session_id);
    let created = false;
    // FB-50: a hook of a known session inside an ignored folder is dropped with no trace
    // (no `hookSeen`: no census, metrics or attention).
    if (entry && this.isIgnored(entry.record)) return [];
    if (entry) {
      this.own.touch(entry, touched, now);
    } else {
      const place =
        meta.cwd === undefined
          ? null
          : this.options.membership.admit(
              meta.cwd,
              this.options.roots(),
              this.hostViews.has(meta.session_id) === false,
            );
      if (!place) return [];
      // H1 creates on `SessionStart`; H3 on any other hook but `SessionEnd` with a live PID.
      if (event === "SessionStart" || (event !== "SessionEnd" && this.pidAlive(signal.pid))) {
        entry = this.createFromHook(meta.session_id, place, signal);
        created = true;
        touched.set(meta.session_id, entry);
      }
    }
    this.lastHookAt = now;
    this.options.hookGap?.hook(meta.session_id, at.mono);
    const pollSoon = entry ? this.hookRows(entry, signal, created, touched) : false;
    const changes: Change[] = this.finish(touched, now);
    if (pollSoon) changes.push({ kind: "pollSoon" });
    changes.push({ kind: "hookSeen", event, fields: [...signal.fields] });
    return changes;
  }

  /** H1–H15 for a session the hub knows (or just created); true when a poll is due soon. */
  private hookRows(
    entry: ClaudeEntry,
    signal: HookSignal,
    created: boolean,
    touched: TouchedSessions<ClaudeEntry>,
  ): boolean {
    const { record } = entry;
    const { event, meta, at } = signal;
    const now = at.wall;
    const stateBefore = created ? null : record.state;
    const waitingForBefore = record.waitingFor;
    // HL6 before H1/H2: another process's hooks on a host-held session.
    if (!created && this.foreignHook(entry, signal)) return false;
    let pollSoon = false;
    if (event === "SessionStart") {
      if (!created && !record.live) {
        // H1 on a known session: a new process resumed it. FB-88 follow-up: a start is not work,
        // so it keeps a removal (a prompt, a tool, a permission or a question clears it through
        // R1) and the session's times (`settleNoWork`).
        this.startProcess(entry, signal.pid, now);
        // FB-110: a new process not started by the hub takes its mode from the settings.
        if (!this.hostBound(record)) this.forgetMode(entry);
      } else if (!created && signal.pid !== null && signal.pid !== record.pid) {
        // H2: a live session under a new PID; its state is unchanged (e.g. `source=compact`).
        if (!this.hostBound(record)) this.forgetMode(entry);
        record.pid = signal.pid;
        record.startedAt = null;
      }
      // FB-34: a resumed or compacted session has a transcript, so it is not a prompt-less ghost.
      if (meta.source === "resume" || meta.source === "compact") record.prompted = true;
      if (created && meta.source === "resume" && !this.hubOwned(record)) {
        this.markRest(entry, true);
      }
    } else {
      if (!created && !record.live) {
        const tombstoned = entry.tombstone !== null && at.mono < entry.tombstone.untilMono;
        if (event === "SessionEnd" || tombstoned || !this.pidAlive(signal.pid)) {
          // H4: a late hook of a process that is gone only marks activity. Its `SessionEnd`
          // after a start with no work does not (`settleNoWork` put the times back); any other
          // hook shows that the process did work.
          if (event !== "SessionEnd") entry.rest = null;
          if (entry.rest?.ended !== true) record.lastActivityAt = now;
          record.lastHookAt = now;
          return false;
        }
        // FB-88: a hook that starts work clears a removal through R1 in `hookRow`.
        this.startProcess(entry, signal.pid, now);
      }
      // FB-54: a task-notification turn is the agent's own wake-up, not a user prompt.
      const notification = event === "UserPromptSubmit" && signal.background?.notification === true;
      const promptedBefore = record.prompted;
      if (event !== "SessionEnd") {
        record.prompted = true; // FB-34: any other hook means work
        entry.rest = null;
      }
      pollSoon = this.hookRow(entry, signal);
      if (event === "Stop" && signal.meta.agent_id === undefined) {
        this.turnEndedWell(entry, touched, now);
      }
      if (notification && !created) record.prompted = promptedBefore;
      this.trackHookIdle(entry, signal);
      this.trackBackground(entry, signal);
    }
    // FB-110: the main agent's own mode (a Shift+Tab in the terminal shows with the next hook);
    // a subagent may run in another.
    if (event !== "SessionEnd" && meta.agent_id === undefined && meta.permission_mode) {
      this.hookMode(entry, meta.permission_mode, at.mono);
    }
    // `SessionEnd` carries no title.
    const title = event === "SessionEnd" ? null : titleOf(meta.session_title);
    if (title !== null) entry.titles.hook = title;
    record.lastActivityAt = now;
    record.lastHookAt = now;
    if (event === "SessionEnd") this.settleNoWork(entry, now);
    if (record.state !== stateBefore || record.waitingFor !== waitingForBefore) {
      entry.lastStateHookMono = at.mono;
    }
    this.refreshActivity(entry, now);
    this.followRegistry(record);
    return pollSoon;
  }

  /** FB-110: the mode a main-agent hook names, unless a host or a fresh switch knows better. */
  private hookMode(entry: ClaudeEntry, mode: string, mono: number): void {
    if (this.hostTellsMode(entry.record.sessionId)) return;
    const late = entry.modeSwitchedAt !== null && mono - entry.modeSwitchedAt < LATE_HOOK_MS;
    if (late && mode !== entry.permissionMode) {
      entry.modeDropped = mode;
      return;
    }
    entry.modeDropped = null;
    entry.permissionMode = mode;
  }

  /**
   * FB-110: the window of a switch is over and no newer hook or switch came: the hook not
   * believed then is the last word. One naming the mode from before the switch may as well be a
   * late one as a switch back, so the mode is then unknown, never a guess. Run by the poll and
   * the probe ticks: there is no timer of its own.
   */
  private settleDroppedModes(
    mono: number,
    now: number,
    touched: TouchedSessions<ClaudeEntry>,
  ): void {
    for (const entry of this.own.all()) {
      const dropped = entry.modeDropped;
      if (dropped === null || entry.modeSwitchedAt === null) continue;
      if (mono - entry.modeSwitchedAt < LATE_HOOK_MS) continue;
      entry.modeDropped = null;
      const { sessionId, live } = entry.record;
      if (!live || this.hostTellsMode(sessionId)) continue;
      this.own.touch(entry, touched, now);
      const clear = entry.modeBefore !== null && dropped !== entry.modeBefore;
      entry.permissionMode = clear ? dropped : null;
      if (!clear) this.options.modes?.set(sessionId, null);
    }
  }

  /**
   * FB-80: the background tasks of a hub-hosted session as the SDK stream tells them. An ended
   * task leaves the set at once. A listed one the hooks have not shown yet is added without a
   * description (a passive one, or one of another kind, is not). Scheduled wakes are no tasks of
   * the stream, and an item it never named (a second writer's) stays as the hooks left it.
   */
  private streamBackground(entry: ClaudeEntry, frame: BackgroundTasksFrame, now: number): void {
    const set = entry.background;
    const wasEmpty = set.size === 0;
    for (const id of frame.ended) {
      entry.backgroundEnded.add(id);
      set.delete(id);
    }
    for (const task of frame.tasks) {
      entry.backgroundEnded.delete(task.id);
      const kind = streamKind(task.type);
      if (kind === null || task.passive === true) continue;
      if (set.has(task.id) || set.size >= BACKGROUND_MAX) continue;
      set.set(task.id, {
        id: task.id,
        kind,
        description: "",
        since: now,
        wakeAt: null,
        endsAt: null,
      });
    }
    if (wasEmpty && set.size > 0) entry.backgroundSince = now;
  }

  /**
   * FB-54: the main agent's pending background work from the hook's derived fields. `Stop`
   * replaces the set (authoritative; ids already present keep their `since` and `wakeAt`, a new
   * scheduled wake takes the time of a wake a `ScheduleWakeup` showed under a synthetic id);
   * a started tool call adds, `TaskStop` and a final task notification remove. A subagent's hook
   * never touches it. `SessionEnd` clears (`endProcess`).
   */
  private trackBackground(entry: ClaudeEntry, signal: HookSignal): void {
    const b = signal.background;
    if (!b || signal.meta.agent_id !== undefined || signal.event === "SessionEnd") return;
    const now = signal.at.wall;
    const set = entry.background;
    const wasEmpty = set.size === 0;
    if (b.snapshot) {
      const synthetic = [...set.values()].filter((item) => item.id.startsWith("wake:"));
      const next = new Map<string, BackgroundEntry>();
      for (const item of b.snapshot) {
        if (next.size >= BACKGROUND_MAX) break;
        if (entry.backgroundEnded.has(item.id)) continue;
        const known = set.get(item.id);
        let since = known?.since ?? now;
        let wakeAt = known?.wakeAt ?? item.wakeAt ?? null;
        let claimedEndsAt: number | null = null;
        // A recurring cron's time never moves: a kept time already past is dropped.
        if (wakeAt !== null && wakeAt < now) wakeAt = null;
        if (!known && item.type === "wakeup" && item.recurring !== true) {
          const claimed = synthetic.shift();
          if (claimed) {
            since = claimed.since;
            wakeAt = claimed.wakeAt !== null && claimed.wakeAt < now ? null : claimed.wakeAt;
            claimedEndsAt = claimed.endsAt;
          }
        }
        next.set(item.id, {
          id: item.id,
          kind: item.type,
          description: item.description,
          since,
          wakeAt,
          endsAt: known ? known.endsAt : (claimedEndsAt ?? null),
        });
      }
      set.clear();
      for (const [id, item] of next) set.set(id, item);
    }
    if (
      b.started &&
      !entry.backgroundEnded.has(b.started.id) &&
      (set.has(b.started.id) || set.size < BACKGROUND_MAX)
    ) {
      const known = set.get(b.started.id);
      set.set(b.started.id, {
        id: b.started.id,
        kind: b.started.type,
        description: b.started.description,
        since: known?.since ?? now,
        wakeAt: b.started.wakeAt ?? known?.wakeAt ?? null,
        endsAt: endsAtOf(b.started, now) ?? known?.endsAt ?? null,
      });
    }
    if (b.stopped !== undefined) set.delete(b.stopped);
    if (b.ended !== undefined) set.delete(b.ended);
    if (wasEmpty && set.size > 0) entry.backgroundSince = now;
  }

  /**
   * FB-80: drops the items whose `endsAt` plus the grace has passed (a monitor that ended by its
   * timeout sends no notice and starts no turn). True when the set changed.
   */
  private expireBackground(entry: ClaudeEntry, now: number): boolean {
    let changed = false;
    for (const [id, item] of entry.background) {
      if (item.endsAt !== null && now >= item.endsAt + BACKGROUND_GRACE_MS) {
        entry.background.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /** FB-27: remembers whether the last main-agent hook says the turn is over. */
  private trackHookIdle(entry: ClaudeEntry, signal: HookSignal): void {
    if (signal.meta.agent_id !== undefined) return;
    switch (signal.event) {
      case "UserPromptSubmit":
      case "PreToolUse":
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionRequest":
        entry.hookIdle = false;
        break;
      case "Stop":
      case "StopFailure":
        entry.hookIdle = true;
        break;
      default:
        break;
    }
  }

  /** H6–H15 on a live session; true when the row asks for a debounced poll. */
  private hookRow(entry: ClaudeEntry, signal: HookSignal): boolean {
    const { record } = entry;
    const { meta, at } = signal;
    const now = at.wall;
    const main = meta.agent_id === undefined;
    const owner = meta.agent_id ?? MAIN_AGENT;
    const stalePrompt =
      meta.prompt_id !== undefined && meta.prompt_id === entry.lastStoppedPromptId;
    switch (signal.event) {
      case "UserPromptSubmit": // H6
        if (!main || stalePrompt) return false;
        entry.openTools.clear();
        this.setState(entry, "working", null, now);
        this.setAlert(entry, null, now); // A3
        if (main && meta.prompt_id !== undefined) entry.promptId = meta.prompt_id;
        return false;
      case "PreToolUse": {
        if (!main) return false; // H8: subagent tools arrive with E04
        const id = meta.tool_use_id;
        if ((id !== undefined && entry.closedToolIds.has(id)) || stalePrompt) return false;
        if (id !== undefined && meta.tool_name !== undefined) {
          entry.openTools.set(id, { name: meta.tool_name, agentId: null, startedMono: at.mono });
        }
        if (meta.tool_name === "AskUserQuestion") {
          this.setState(entry, "waiting", "question", now);
          entry.waitOwner = MAIN_AGENT;
          return true;
        }
        if (record.state === "idle") this.setState(entry, "working", null, now);
        return false;
      }
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied": {
        // H9
        if (
          main &&
          !stalePrompt &&
          signal.event === "PostToolUseFailure" &&
          signal.subagent?.isInterrupt !== true
        ) {
          entry.toolErrorAt = now; // E05 story 5: a failed tool call of the main agent
        }
        const id = meta.tool_use_id;
        if (id !== undefined) {
          entry.openTools.delete(id);
          entry.closedToolIds.add(id);
        }
        if (record.state === "waiting" && entry.waitOwner === owner) {
          this.setState(entry, "working", null, now);
        }
        return false;
      }
      case "PermissionRequest": // H10
        // Claude Code also routes AskUserQuestion through PermissionRequest; it stays a question.
        this.setState(
          entry,
          "waiting",
          meta.tool_name === "AskUserQuestion" ? "question" : "permission_prompt",
          now,
        );
        entry.waitOwner = owner;
        return true;
      case "Notification": {
        const type = meta.notification_type;
        if (type === "permission_prompt" && record.state !== "waiting") {
          // H11
          this.setState(entry, "waiting", "permission_prompt", now);
          entry.waitOwner = owner;
        } else if (
          type === "idle_prompt" &&
          (record.state === "idle" || record.state === "working")
        ) {
          this.setState(entry, "idle", null, now); // H12
        }
        return true; // H13
      }
      case "Stop":
      case "StopFailure": {
        // H14
        if (!main) return false;
        if (meta.prompt_id !== undefined) entry.lastStoppedPromptId = meta.prompt_id;
        entry.openTools.clear();
        this.setState(entry, "idle", null, now);
        // A1: hooks do not fire on interrupted turns, so a StopFailure is an error end.
        // A late StopFailure of an earlier prompt, after a newer prompt started, sets nothing.
        const late =
          meta.prompt_id !== undefined &&
          entry.promptId !== null &&
          meta.prompt_id !== entry.promptId;
        if (signal.event === "StopFailure" && !late) {
          const alert = alertOfError(meta.error);
          this.setAlert(entry, alert, now);
          this.options.account?.turnFailed(alert);
        }
        return false;
      }
      case "SessionEnd": // H15
        this.endProcess(entry, signal);
        return false;
      case "SubagentStart": // H16: the watchdog domain tracks it; the main session is unchanged
        return false;
      case "SubagentStop": // H17
        // Only a wait owned by that very subagent ends with it.
        if (
          meta.agent_id !== undefined &&
          record.state === "waiting" &&
          entry.waitOwner === owner
        ) {
          this.setState(entry, "working", null, now);
        }
        return false;
      case "SessionStart":
        return false;
    }
  }

  /**
   * H15: the process ended. Not live; `ended` for a clear/logout/exit reason, else `asleep`;
   * open tools and the wait go with it; the PID is tombstoned for `endTombstoneMs` (monotonic).
   * `holder` becomes `none` through `followRegistry` (not live is never held).
   */
  private endProcess(entry: ClaudeEntry, signal: HookSignal): void {
    const { record } = entry;
    const reason = endReasonOf(signal.meta.reason);
    const pid = record.pid ?? signal.pid;
    const now = signal.at.wall;
    const hubOwned = this.hubOwned(record);
    record.live = false;
    this.dropUnlinkedHostView(record.sessionId);
    record.endReason = reason;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    entry.background.clear();
    this.setState(entry, ENDED_REASONS.has(reason) ? "ended" : "asleep", null, now);
    this.settleNoWork(entry, now);
    entry.tombstone = {
      pid,
      untilMono: signal.at.mono + (this.options.endTombstoneMs ?? END_TOMBSTONE_MS),
    };
    this.dropGhost(record, hubOwned, now);
  }

  /** FB-34: the hub launched, hosts or expects the session (checked before its host view goes). */
  private hubOwned(record: SessionRecord): boolean {
    return (
      record.origin === "hub" || record.holder === "host" || this.hostViews.has(record.sessionId)
    );
  }

  /** FB-88 follow-up: a process starts on a resting session; remember the times to restore. */
  private markRest(entry: ClaudeEntry, firstSight = false): void {
    const { record } = entry;
    if (record.live && !firstSight) return;
    entry.rest = {
      lastActivityAt: record.lastActivityAt,
      stateSince: record.stateSince,
      state: record.state,
      firstSight,
      ended: false,
      permissionMode: entry.permissionMode,
    };
  }

  /**
   * FB-88 follow-up: the process ended with no work since its start: `lastActivityAt` (and
   * `stateSince`, when the resting state is the same) go back to what they were, so `finish`
   * announces the session's leaving the roster when it is outside the window again. A session
   * first seen through that start is flagged removed instead, like a ghost (`dropGhost`).
   */
  private settleNoWork(entry: ClaudeEntry, now: number): void {
    const rest = entry.rest;
    if (!rest) return;
    const { record } = entry;
    if (rest.firstSight) {
      if (!record.live) record.removedAt ??= now;
      return;
    }
    record.lastActivityAt = rest.lastActivityAt;
    entry.permissionMode = rest.permissionMode;
    if (record.state === rest.state) record.stateSince = rest.stateSince;
    rest.ended = true;
  }

  /**
   * FB-34: a process that ended on a hook-covered session that never got a prompt or a turn (the
   * IDE plugin's short `claude` starts) leaves the roster like a removed session: `removedAt`
   * is set and `finish` announces `session.removed`. Never for a hub-launched or hosted session.
   */
  private dropGhost(record: SessionRecord, hubOwned: boolean, now: number): void {
    if (record.prompted !== false || record.lastTurnEndAt !== null || hubOwned) return;
    if (record.live || record.removedAt !== null) return;
    record.removedAt = now;
  }

  /** H1 / H3: a session first seen through a hook, live and idle, origin unknown until a row. */
  private createFromHook(
    sessionId: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    signal: HookSignal,
  ): ClaudeEntry {
    const now = signal.at.wall;
    const activity = deriveActivity("idle", null, null, now);
    const record: SessionRecord = {
      sessionId,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: null,
      hubTitle: null,
      origin: "unknown",
      kind: null,
      state: "idle",
      stateSince: now,
      waitingFor: null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: signal.pid,
      backgroundId: null,
      provider: CLAUDE_PROVIDER,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: null,
      lastActivityAt: now,
      lastHookAt: now,
      alert: null,
      alertAt: null,
      lastTurnEndAt: null,
      seenTurnEndAt: null,
      // FB-34: seen from its start; a hook other than `SessionStart` means it is not new.
      prompted: signal.event !== "SessionStart",
      warning: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.own.add(entry);
    return entry;
  }

  /**
   * H1 / H5: a new process runs the session: live, idle, the header PID, a clean slate. FB-88
   * follow-up: starting is not work, so a removal stays (R1 clears it when the session turns
   * working or waiting) and the times before the start are kept for `settleNoWork`.
   */
  private startProcess(entry: ClaudeEntry, pid: number | null, now: number): void {
    const { record } = entry;
    this.markRest(entry);
    record.live = true;
    if (pid !== record.pid) {
      // FB-110: not proven to be the process whose mode is held.
      if (!this.hostBound(record)) this.forgetMode(entry);
      record.pid = pid;
      record.startedAt = null;
    }
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    entry.background.clear();
    this.setState(entry, "idle", null, now);
  }

  /** The shim's header PID is alive; an absent header counts as not alive. */
  private pidAlive(pid: number | null): boolean {
    return pid !== null && this.options.isAlive(pid);
  }

  // --- poll rows -------------------------------------------------------------------------

  /**
   * Rows with a `sessionId`, admitted by membership (known sessions bypass it), one per
   * `sessionId` (P9: the latest `startedAt` wins). Foreign rows leave no trace.
   */
  private admitRows(rows: readonly AgentRow[]): Array<{
    row: AgentRow;
    sessionId: string;
    place: ReturnType<Membership["admit"]>;
  }> {
    const roots = this.options.roots();
    const bySession = new Map<
      string,
      { row: AgentRow; sessionId: string; place: ReturnType<Membership["admit"]> }
    >();
    const duplicates = new Set<string>();
    for (const row of rows) {
      const sessionId = row.sessionId;
      if (typeof sessionId !== "string" || sessionId.length === 0) continue;
      if (sessionId.includes(":")) continue;
      const known = this.own.get(sessionId) !== undefined;
      const place = known
        ? null
        : this.options.membership.admit(row.cwd, roots, !this.hostViews.has(sessionId));
      if (!known && !place) continue;
      const previous = bySession.get(sessionId);
      if (previous) {
        duplicates.add(sessionId);
        if (row.startedAt <= previous.row.startedAt) continue;
      }
      bySession.set(sessionId, { row, sessionId, place });
    }
    for (const sessionId of duplicates) {
      this.options.log?.warn("agents_row_duplicate", { sessionId });
    }
    return [...bySession.values()];
  }

  /** P1: an unknown session under a registered root, created when its PID is alive. */
  private discover(
    sessionId: string,
    row: AgentRow,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
    touched: TouchedSessions<ClaudeEntry>,
  ): void {
    if (typeof row.pid === "number" && !this.options.isAlive(row.pid)) return;
    const mapped = this.mapRow(row) ?? { state: "idle" as const, waitingFor: null };
    const activity = deriveActivity(mapped.state, null, null, now);
    // P1′: a session the launcher expects takes neither origin nor title from a row.
    const view = this.hostViews.get(sessionId);
    const record: SessionRecord = {
      sessionId,
      provider: CLAUDE_PROVIDER,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: view ? view.title : null,
      hubTitle: null,
      origin: view ? "unknown" : this.rowOrigin(row),
      kind: row.kind,
      state: mapped.state,
      stateSince: now,
      waitingFor: mapped.state === "waiting" ? mapped.waitingFor : null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: row.pid ?? null,
      backgroundId: row.id ?? null,
      backgroundState: row.state ?? null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: row.startedAt,
      lastActivityAt: now,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      lastTurnEndAt: null,
      seenTurnEndAt: null,
      prompted: true,
      warning: null,
      updatedAt: now,
    };
    this.followRegistry(record);
    const entry = newEntry(record);
    this.own.add(entry);
    touched.set(sessionId, entry);
  }

  /** P3: a known session that is not live is listed again (R1 clears a removal). */
  private revive(entry: ClaudeEntry, row: AgentRow, now: number): void {
    const { record } = entry;
    const polledRow = this.mapRow(row);
    const mapped = polledRow
      ? this.settledPoll(entry, polledRow)
      : { state: "idle" as const, waitingFor: null };
    // FB-88: a removal holds for an idle process, also a new one; it clears when the launcher
    // expects a host, and a working or waiting row clears it through R1 in `setState`. The
    // times before the start are kept for `settleNoWork` unless the hub starts it.
    const expected = this.hostViews.get(record.sessionId)?.expected === true;
    if (expected) clearRemoval(entry);
    else this.markRest(entry);
    // FB-110: after `markRest`, which gives the mode back if this process does no work.
    const same = row.pid === record.pid && row.startedAt === record.startedAt;
    if (!same && !this.hostBound(record)) this.forgetMode(entry);
    record.live = true;
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    this.followRow(record, row);
    this.setState(entry, mapped.state, mapped.waitingFor, now);
  }

  /**
   * P5′ / FB-27: the CLI reports an open AskUserQuestion as `input needed`; an open question
   * request keeps (or sets) `question`, and a session whose last main-agent hook says the turn
   * is over shows the CLI's idle prompt as idle.
   */
  private settledPoll(
    entry: ClaudeEntry,
    polled: { state: SessionState; waitingFor: string | null },
  ): { state: SessionState; waitingFor: string | null } {
    if (polled.state !== "waiting" || polled.waitingFor !== "input_needed") return polled;
    if (this.options.hasOpenQuestion?.(entry.record.sessionId) === true) {
      return { ...polled, waitingFor: "question" };
    }
    if (entry.hookIdle && entry.record.holder !== "host")
      return { state: "idle", waitingFor: null };
    return polled;
  }

  /** P4–P8: a known live session is listed. */
  private refresh(entry: ClaudeEntry, row: AgentRow, signal: PollSignal, now: number): void {
    const { record } = entry;
    entry.missCount = 0;
    const newProcess = record.pid !== null && row.pid !== undefined && row.pid !== record.pid;
    if (newProcess && !this.hostBound(record)) this.forgetMode(entry);
    this.followRow(record, row);
    const polled = this.mapRow(row);
    if (!polled) return; // P8
    const mapped = this.settledPoll(entry, polled);
    const wasBusy = record.state === "working" || record.state === "waiting";
    const nowBusy = mapped.state === "working" || mapped.state === "waiting";
    // `no-hooks`: only a poll that really moves a tracked, not busy session to busy counts.
    const rawBusy = polled.state === "working";
    const moves =
      !wasBusy &&
      rawBusy &&
      nowBusy &&
      signal.startedAt.mono >= entry.lastStateHookMono + this.options.hookGraceMs &&
      this.hookGapTracked(record.sessionId);
    this.options.hookGap?.polled(record.sessionId, rawBusy, moves, signal.startedAt.mono);
    if (mapped.state === record.state) {
      // P5: the poll agrees; it may refine `waitingFor`.
      // `input_needed` is the CLI's coarser label for an open question; keep `question`.
      const coarser = record.waitingFor === "question" && mapped.waitingFor === "input_needed";
      if (record.state === "waiting" && mapped.waitingFor !== null && !coarser) {
        record.waitingFor = mapped.waitingFor;
      }
      return;
    }
    // P6 / P7: a poll moves state only when it started after the hook grace.
    if (signal.startedAt.mono >= entry.lastStateHookMono + this.options.hookGraceMs) {
      this.setState(entry, mapped.state, mapped.waitingFor, now);
    }
  }

  /** P4 fields: `pid`, background id and state follow each row; origin and title fill in. */
  private followRow(record: SessionRecord, row: AgentRow): void {
    const pid = row.pid ?? null;
    // A hook-created session (H1, H3) has no `startedAt` until its first row.
    if (pid !== record.pid || record.startedAt === null) {
      record.pid = pid;
      record.startedAt = row.startedAt;
    }
    record.kind = row.kind;
    record.backgroundId = row.id ?? null;
    record.backgroundState = row.state ?? null;
    // P1′: an SDK session's row `name` is random per process; a hosted session keeps its own.
    // A hub session keeps them too after a core restart, when no host view exists yet.
    if (!this.hostViews.has(record.sessionId) && record.origin !== "hub") {
      if (record.origin === "unknown") record.origin = this.rowOrigin(row);
    }
    this.followRegistry(record);
  }

  /** P1 origin: `plugin` when a registry entry has the row's PID, else `background` or `cli`. */
  private rowOrigin(row: AgentRow): Origin {
    if (typeof row.pid === "number" && this.registryPids.has(row.pid)) return "plugin";
    return row.kind === "background" ? "background" : "cli";
  }

  /** The row's mapped state, or null for an unknown `status` (recorded for doctor). */
  private mapRow(row: AgentRow): ReturnType<typeof mapStatus> {
    const mapped = mapStatus(row.status, row.waitingFor);
    if (!mapped && typeof row.status === "string") this.recordUnknownStatus(row.status);
    return mapped;
  }

  private recordUnknownStatus(status: string): void {
    const value = censusValue(status);
    if (this.unknownStatuses.has(value) || this.unknownStatuses.size >= CENSUS_MAX) return;
    this.unknownStatuses.add(value);
    this.options.log?.warn("agents_status_unknown", { status: value });
  }

  // --- state -----------------------------------------------------------------------------

  /**
   * X1 / X2: the process is gone; `ended` after a clear/logout/exit end, else `asleep`. Its
   * open tools and wait owner went with the process.
   */
  private gone(entry: ClaudeEntry, now: number): void {
    const { record } = entry;
    const hubOwned = this.hubOwned(record);
    record.live = false;
    this.dropUnlinkedHostView(record.sessionId);
    record.holder = "none";
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    entry.background.clear();
    const ended = record.endReason !== null && ENDED_REASONS.has(record.endReason);
    this.setState(entry, ended ? "ended" : "asleep", null, now);
    // FB-88: a process that still lives (misses only) must not leave a sticky ghost removal.
    const processGone = record.pid === null || !this.options.isAlive(record.pid);
    if (processGone || entry.rest?.firstSight !== true) this.settleNoWork(entry, now);
    if (processGone) {
      this.dropGhost(record, hubOwned, now);
    }
  }

  /**
   * Sets state (moving `stateSince` and `lastActivityAt` on a change) and the activity.
   * Leaving `waiting` clears `waitOwner`. R1: going from idle, asleep or ended to working or
   * waiting (by any row) clears a removal, since the session was taken up again.
   */
  private setState(
    entry: ClaudeEntry,
    state: SessionState,
    waitingFor: string | null,
    now: number,
  ): void {
    moveState(entry.record, state, waitingFor, now);
    if (state === "working" || state === "waiting") entry.rest = null; // work
    if (state !== "waiting") entry.waitOwner = null;
    this.refreshActivity(entry, now);
  }

  /** Activity from `state` and the most recently started open main-agent tool (AD-16). */
  private refreshActivity(entry: ClaudeEntry, now: number): void {
    const { record } = entry;
    let tool: OpenTool | null = null;
    for (const open of entry.openTools.values()) {
      if (open.agentId !== null) continue;
      if (tool === null || open.startedMono >= tool.startedMono) tool = open;
    }
    const activity = deriveActivity(
      record.state,
      tool?.name ?? null,
      { kind: record.activityKind, tool: record.currentTool, since: record.activitySince },
      now,
    );
    record.activityKind = activity.kind;
    record.currentTool = activity.tool;
    record.activitySince = activity.since;
  }

  /**
   * FB-95: a turn of any session ended well, so the sign-in works: that session's own account
   * alert is gone and the other sessions' fall back to `turn_error` (the words "not signed in"
   * must not outlive the sign-in).
   */
  private turnEndedWell(
    except: ClaudeEntry | null,
    touched: TouchedSessions<ClaudeEntry>,
    now: number,
  ): void {
    this.options.account?.turnEndedWell();
    for (const other of this.own.all()) {
      if (!isAccountAlert(other.record.alert)) continue;
      this.own.touch(other, touched, now);
      // The session that ended well loses the mark; every other one falls back to a plain error.
      this.setAlert(other, null, now);
      if (other !== except) this.setAlert(other, TURN_ERROR, now);
    }
  }

  /** FB-95: the account check went from signed out to signed in. */
  accountSignedIn(now: number): void {
    const touched: TouchedSessions<ClaudeEntry> = new Map();
    this.turnEndedWell(null, touched, now);
    if (touched.size > 0) this.finish(touched, now);
  }

  /** Rows A1–A3 (AD-58): the session's mark, set with its time or cleared. */
  private setAlert(entry: ClaudeEntry, alert: string | null, now: number): void {
    const { record } = entry;
    // FB-95: a generic error never replaces the known cause of the same turn (a new turn clears it).
    if (alert === TURN_ERROR && isAccountAlert(record.alert)) return;
    if (record.alert === alert) return;
    record.alert = alert;
    record.alertAt = alert === null ? null : now;
  }
}

const RESTING_STATES: ReadonlySet<SessionState> = new Set(["idle", "asleep", "ended"]);
const WORKING_STATES: ReadonlySet<SessionState> = new Set(["working", "waiting"]);

/** FB-88: a rule other than R1 clears the removal, the user's (known only to the core) included. */
function clearRemoval(entry: ClaudeEntry): void {
  entry.record.removedAt = null;
  entry.unremove = true;
}

/**
 * R1 and the state fields of a state change: a move from idle, asleep or ended to working or
 * waiting clears a removal; `stateSince` and `lastActivityAt` move on a change; `waitingFor`
 * is kept only while waiting. (The core applies the same rule to its own copy when the state
 * group arrives, so a user's removal clears on the same move.)
 */
function moveState(
  record: SessionRecord,
  state: SessionState,
  waitingFor: string | null,
  now: number,
): void {
  if (RESTING_STATES.has(record.state) && WORKING_STATES.has(state)) record.removedAt = null;
  // FB-34: working or waiting means the session got a prompt.
  if (WORKING_STATES.has(state)) record.prompted = true;
  // FB-26: a main agent's turn ends when it goes from working to idle (not to waiting).
  if (record.state === "working" && state === "idle") {
    record.lastTurnEndAt = now;
    record.prompted = true;
  }
  if (record.state !== state) {
    record.state = state;
    record.stateSince = now;
    record.lastActivityAt = now;
  }
  record.waitingFor = state === "waiting" ? waitingFor : null;
}

/**
 * FB-80: the background kind of an SDK `task_type`; null for one the hub does not add from the
 * stream (a subagent's, or a type it does not know).
 */
function streamKind(type: string): string | null {
  if (type === "local_bash") return "shell";
  return type.includes("monitor") ? "monitor" : null;
}

/** FB-80: when a freshly started background item ends by itself; null when it never does. */
function endsAtOf(item: BackgroundItem, now: number): number | null {
  if (item.type === "monitor") return item.timeoutMs === undefined ? null : now + item.timeoutMs;
  if (item.type === "wakeup" && item.recurring !== true && item.wakeAt !== undefined) {
    return item.wakeAt;
  }
  return null;
}

/** A host view before HL1: nothing expected, held or linked. */
function newHostView(): HostView {
  return {
    expected: false,
    held: false,
    linked: false,
    title: null,
    projectId: null,
    hostPid: null,
    claudePid: null,
    continued: false,
    secondWriterPid: null,
    secondWriterAtMono: Number.NEGATIVE_INFINITY,
  };
}

function newEntry(record: SessionRecord): ClaudeEntry {
  return {
    unremove: false,
    workedAt: null,
    titles: { hook: null, custom: null },
    modelRead: null,
    effortRead: null,
    permissionMode: null,
    modeSwitchedAt: null,
    modeBefore: null,
    modeDropped: null,
    record,
    missCount: 0,
    probeDeadCount: 0,
    lastStateHookMono: Number.NEGATIVE_INFINITY,
    tombstone: null,
    openTools: new Map(),
    closedToolIds: new RecentIds(),
    waitOwner: null,
    lastStoppedPromptId: null,
    promptId: null,
    alertBeforeTurn: null,
    hookIdle: false,
    hubInterrupt: false,
    toolErrorAt: null,
    background: new Map(),
    backgroundSince: 0,
    backgroundEnded: new RecentIds(BACKGROUND_ENDED_MAX),
    rest: null,
  };
}
