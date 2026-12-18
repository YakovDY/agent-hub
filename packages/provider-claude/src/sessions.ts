/**
 * Claude Code's session rules (AD-25): one synchronous `apply(signal) -> Change[]` that alone
 * defines the state of a Claude session. It implements the arch-epic transition table's poll
 * rows (P1–P9, X1, X2), hook rows H1–H15 (story 1.5; H15 `SessionEnd` and its tombstone,
 * story 1.7), membership, the activity table, the Swttch registry's `holder` / `origin`
 * (story 1.8), row R1 and the `agentsPoll` / `swttch` / `history` / `lastHookAt` health. E02
 * adds the session host rows HL1–HL5, P1′ and (story 4) HL6 with the derived `warning`
 * (`continued_in_hub`, `second_writer`).
 *
 * The store every provider shares (the map of sessions, the roster window, removal, the sweep)
 * is `domain/roster.ts`; this class sees only its own sessions through `OwnSessions` (FB-15).
 *
 * Rows and hooks whose `cwd` is under no registered root (and whose `sessionId` is unknown)
 * are dropped here in the same tick: they are never stored, logged, evented, counted or kept,
 * beyond the realpath cache in `Membership` (AD-4).
 */
import {
  DEFAULT_HEALTH,
  EffortLevel,
  type EndReason,
  type Health,
  type Holder,
  type Origin,
  type Session,
  SessionAlert,
  type SessionState,
  SessionWarning,
  toTime,
} from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import { activityKindOf, deriveActivity } from "@agent-hub/core/internal/domain/activity";
import type { Membership } from "@agent-hub/core/internal/domain/membership";
import {
  moveState,
  type OwnSessions,
  type Roster,
  type RosterEntry,
  type Change as StoreChange,
  type TouchedSessions,
} from "@agent-hub/core/internal/domain/roster";
import type { Logger } from "@agent-hub/core/internal/log";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { AgentRow } from "./agents-poller/row.ts";
import { type HostView, type PluginRoute, steerOf } from "./control/message-router.ts";
import type { BackgroundItem, HookEventName } from "./hook-ingress/meta.ts";
import {
  type ShadowCallback,
  ShadowEmitter,
  type ShadowMemory,
  type ShadowOrigin,
} from "./shadow.ts";
import type {
  HistoryHealthSignal,
  HookSignal,
  HostSignal,
  PollSignal,
  ProbeSignal,
  RegistryRoute,
  RegistrySignal,
  Signal,
  TitleSignal,
} from "./signals.ts";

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
export interface ClaudeEntry extends RosterEntry {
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
   * FB-54: the main agent's pending background work by id (memory only, never stored); an idle
   * session with a non-empty set shows `waiting_background`. Empty after a restart until the
   * next hook.
   */
  background: Map<string, BackgroundEntry>;
  /** FB-54: when `background` last went from empty to non-empty (wall ms). */
  backgroundSince: number;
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
  } | null;
}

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
 * P4b-2a: the shadow batch's origin for a signal. `hook:<event>`, `poll` and `registry` are what
 * metrics attribute today; the others carry their signal name (P4b-2b decides their metrics).
 */
function shadowOriginOf(signal: Signal): ShadowOrigin {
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
      return { source: "probe", at: toTime(signal.at.wall), settle: true };
    case "host":
      return { source: "host", at: toTime(signal.at.wall) };
    case "title":
      return { source: "title", at: toTime(signal.at.wall) };
    case "pollFailed":
      return { source: "poll", at: toTime(signal.endedAt.wall) };
    case "historyHealth":
      return { source: "history", at: toTime(signal.at.wall) };
  }
}

/** The store's changes plus the two that only Claude's signals produce. */
export type Change =
  | StoreChange
  /** H7 `AskUserQuestion`, H10, H11, H13: bring the next poll forward (debounced). */
  | { kind: "pollSoon" }
  /** An admitted hook (not dropped as outside): its top-level field names, for the census. */
  | { kind: "hookSeen"; event: HookEventName; fields: string[] };

export interface ClaudeSessionsOptions {
  /** The shared store; Claude's sessions live in it under `CLAUDE_PROVIDER`. */
  roster: Roster;
  isAlive: (pid: number) => boolean;
  hookGraceMs: number;
  /** H15 tombstone length (`endTombstoneMs`, default 10 000). */
  endTombstoneMs?: number;
  log?: Logger;
  /** Row P5′ (AD-55): the session has an open `question` attention request (late-bound). */
  hasOpenQuestion?: (sessionId: string) => boolean;
  /**
   * P4b-2a, tests only: receives the `session.batch` this class would emit for each signal (the
   * diff of the touched sessions against what it last emitted). Absent in production: no
   * projection is computed.
   */
  onShadowBatch?: ShadowCallback;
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
  private readonly own: OwnSessions<ClaudeEntry>;
  private agentsPoll: Health["agentsPoll"] = "ok";
  private failedPolls = 0;
  private lastPollAt: number | null = null;
  /** Receive time (wall) of the last admitted hook. */
  private lastHookAt: number | null = null;
  private history: Health["history"] = "ok";
  /** FB-65: the tunnel check's verdict, set by the core's monitor (not by a signal). */
  private remote: Health["remote"];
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
  /** FB-72: the model/effort wire fields (set once at boot; absent in tests that need none). */
  private settingsWire:
    | ((
        sessionId: string,
        transcriptModel: string | null,
        transcriptEffort: string | null,
      ) => Partial<Session>)
    | null = null;

  /** FB-72: gives `wireOf` the model and effort fields of a session. */
  setSettingsWire(
    wire: (
      sessionId: string,
      transcriptModel: string | null,
      transcriptEffort: string | null,
    ) => Partial<Session>,
  ): void {
    this.settingsWire = wire;
    // Every session's wire changed outside a signal (no-op when the shadow is off).
    this.shadowEmit(
      [...this.own.all()].map((entry) => entry.record.sessionId),
      this.shadowNow,
    );
  }

  /** P4b-2a: the shadow emitter; null (and never consulted) unless `onShadowBatch` is set. */
  private readonly shadow: ShadowEmitter | null;
  /** The signal being applied, as the shadow batch's origin. */
  private shadowOrigin: ShadowOrigin | null = null;
  /** The latest wall time a signal or finish saw (stamps shadow-only emits). */
  private shadowNow = 0;

  constructor(options: ClaudeSessionsOptions) {
    this.options = options;
    const own = options.roster.provider<ClaudeEntry>(CLAUDE_PROVIDER, {
      wire: (record) => this.wireOf(record),
      warning: (record) => this.warningOf(record),
    });
    this.shadow = options.onShadowBatch ? new ShadowEmitter(options.onShadowBatch) : null;
    this.own = this.shadow
      ? {
          ...own,
          finish: (touched, now) => {
            const changes = own.finish(touched, now);
            this.shadowEmit([...touched.keys()], now);
            return changes;
          },
        }
      : own;
  }

  /** P4b-2a: emits the shadow batch of `ids` (a no-op unless the shadow is on). */
  private shadowEmit(ids: Iterable<string>, now: number, source?: ShadowOrigin): void {
    if (!this.shadow) return;
    this.shadowNow = now;
    const records: { record: SessionRecord; memory: ShadowMemory }[] = [];
    for (const id of ids) {
      const entry = this.own.get(id);
      if (entry) records.push({ record: entry.record, memory: this.shadowMemoryOf(entry) });
    }
    this.shadow.emit(
      records,
      source ?? this.shadowOrigin ?? { source: "shadow", at: toTime(now) },
      { wall: now, mono: 0 },
    );
  }

  /** The wire fields of a session that are memory, not stored, as the shadow item carries them. */
  private shadowMemoryOf(entry: ClaudeEntry): ShadowMemory {
    const { record } = entry;
    const wire = this.wireOf(record);
    const display: NonNullable<ShadowMemory["display"]> = {
      title: entry.titles.custom ?? record.title ?? entry.titles.hook ?? null,
    };
    if (wire.state !== undefined) display.state = wire.state;
    if (wire.waitingFor !== undefined) display.waitingFor = wire.waitingFor;
    if (wire.stateSince !== undefined) display.stateSince = wire.stateSince;
    if (wire.activity !== undefined) display.activity = wire.activity;
    const memory: ShadowMemory = {
      steer: wire.steer,
      toolErrorAt: wire.toolErrorAt ?? null,
      backgroundTasks: wire.backgroundTasks ?? [],
      warning: record.warning,
      display,
    };
    if (this.settingsWire) {
      memory.model = entry.modelRead
        ? { value: entry.modelRead, displayName: entry.modelRead }
        : null;
      memory.effort = EffortLevel.safeParse(entry.effortRead).data ?? null;
    }
    return memory;
  }

  /**
   * Loads stored Claude sessions (boot). Memory-only fields start fresh. `now` starts the
   * store's sweep bookkeeping: a session already outside the window at load is not in the
   * snapshot and gets no `aged_out` event.
   *
   * A live session stored with holder `host` whose `hosts` row is still open (`openHosts`)
   * keeps holder `host` with a held, unlinked host view (E02 story 3): `steer` says
   * `host_unreachable` until the host watcher links it (HL1), HL4 can end it, and it counts
   * against `maxHosts`. Any other stored `host` holder becomes `none`.
   *
   * `warning` (E02 story 4): `continued_in_hub` stays only for such a kept held view (its
   * `hosts` row has origin `continue`, or the stored warning says so); `second_writer` is
   * dropped and re-detected by HL6; every other session's warning is null.
   */
  load(
    records: readonly SessionRecord[],
    now: number,
    openHosts: ReadonlyArray<{
      sessionId: string;
      hostPid: number;
      claudePid: number | null;
      origin?: "launch" | "continue";
    }> = [],
  ): void {
    const open = new Map(openHosts.map((row) => [row.sessionId, row]));
    const entries: ClaudeEntry[] = [];
    for (const record of records) {
      const row = open.get(record.sessionId);
      const held = record.holder === "host" && record.live && row !== undefined;
      const holder: Holder = record.holder === "host" && !held ? "none" : record.holder;
      const entry = newEntry({ ...record, holder });
      entries.push(entry);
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
      this.shadow?.seedRaw(record, entry.record);
    }
    this.options.roster.load(entries, now);
    // P4b-2a: the load batch carries the holder correction and every session's memory.
    this.shadowEmit(
      entries.map((entry) => entry.record.sessionId),
      now,
      { source: "load", at: toTime(now) },
    );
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
      ...(this.settingsWire?.(record.sessionId, own?.modelRead ?? null, own?.effortRead ?? null) ??
        {}),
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
      wakeAt: item.wakeAt === null ? null : toTime(item.wakeAt),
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
    const entry = this.own.get(sessionId);
    if (!entry?.record.live || entry.record.holder !== "plugin") return [];
    if (entry.record.pid !== null && entry.record.pid !== pid) return [];
    if (this.options.isAlive(pid)) return [];
    const touched: TouchedSessions = new Map();
    this.own.touch(entry, touched, now);
    this.gone(entry, now);
    return this.own.finish(touched, now);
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
    this.shadowEmit([sessionId], this.shadowNow);
  }

  /** A launch that never reached HL1 gave up: forget the expectation. */
  forgetExpected(sessionId: string): void {
    const view = this.hostViews.get(sessionId);
    if (view && !view.held) this.hostViews.delete(sessionId);
    else if (view) view.expected = false;
    this.shadowEmit([sessionId], this.shadowNow);
  }

  /** Stores the tunnel check's verdict; the caller publishes `health.updated`. */
  setRemoteHealth(remote: Health["remote"]): void {
    this.remote = remote;
  }

  get health(): Health {
    return {
      ...DEFAULT_HEALTH,
      agentsPoll: this.agentsPoll,
      swttch: this.swttch,
      history: this.history,
      lastPollAt: this.lastPollAt === null ? null : toTime(this.lastPollAt),
      lastHookAt: this.lastHookAt === null ? null : toTime(this.lastHookAt),
      ...(this.remote ? { remote: this.remote } : {}),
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
    if (!this.shadow) return this.applySignal(signal);
    this.shadowOrigin = shadowOriginOf(signal);
    try {
      return this.applySignal(signal);
    } finally {
      this.shadowOrigin = null;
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

    const touched: TouchedSessions = new Map();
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
      if (!entry.record.live) this.revive(entry, row, now);
      else this.refresh(entry, row, signal, now);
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

    changes.push(...this.own.finish(touched, now));
    return changes;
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
    const touched: TouchedSessions = new Map();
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
    return this.own.finish(touched, now);
  }

  /**
   * The registry's full state: `holder` (and the `origin` upgrade) of every known session
   * follows it, and `health.swttch` takes its value. Idempotent: when nothing differs, nothing
   * changes and nothing is emitted.
   */
  private applyRegistry(signal: RegistrySignal): Change[] {
    const changes: Change[] = [];
    const now = signal.at.wall;
    const touched: TouchedSessions = new Map();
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
    changes.push(...this.own.finish(touched, now));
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
      if (entry) entry.record.removedAt = null;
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
    touched: TouchedSessions,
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
    if (
      entry.titles.custom === custom &&
      entry.modelRead === model &&
      entry.effortRead === effort
    ) {
      return [];
    }
    const touched: TouchedSessions = new Map();
    const now = signal.at.wall;
    this.own.touch(entry, touched, now);
    entry.titles.custom = custom;
    entry.modelRead = model;
    entry.effortRead = effort;
    return this.own.finish(touched, now);
  }

  /** The hub launch title or the hook title of a session, for history (never SDK sources). */
  memoryTitle(sessionId: string): string | null {
    const entry = this.own.get(sessionId);
    return entry ? (entry.record.title ?? entry.titles.hook) : null;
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
    const touched: TouchedSessions = new Map();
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
          if (frame.isError === true && !interrupted) this.setAlert(entry, TURN_ERROR, now);
          entry.hubInterrupt = false;
        } else {
          // A3: a new turn clears the mark and the interrupt guard.
          this.setAlert(entry, null, now);
          entry.hubInterrupt = false;
          if (entry.record.state !== "waiting") this.setState(entry, "working", null, now);
        }
        entry.lastStateHookMono = at.mono;
        entry.record.lastActivityAt = now;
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
    return this.own.finish(touched, now);
  }

  /** HL1: the host said `ready` (on every new link). */
  private hostReady(
    sessionId: string,
    frame: Extract<HostSignal["frame"], { t: "ready" }>,
    signal: HostSignal,
    touched: TouchedSessions,
  ): void {
    const { at } = signal;
    const now = at.wall;
    let entry = this.own.get(sessionId);
    const isNew = entry === undefined;
    if (entry) {
      this.own.touch(entry, touched, now);
    } else {
      // FB-50: a hub-launched or continued session is never ignored.
      const place = this.options.roster.membership.admit(
        frame.cwd,
        this.options.roster.roots(),
        false,
      );
      if (!place) return;
      entry = this.createFromHost(sessionId, place, now);
      touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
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
    const turnAfterRemoval =
      frame.lastTurn !== null &&
      record.removedAt !== null &&
      Date.parse(frame.lastTurn.startedAt) > record.removedAt;
    if (launchedByHub || turnAfterRemoval) record.removedAt = null;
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
  private hostEnded(sessionId: string, signal: HostSignal, touched: TouchedSessions): void {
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
    const touched: TouchedSessions = new Map();
    let entry = this.own.get(meta.session_id);
    let created = false;
    // FB-50: a hook of a known session inside an ignored folder is dropped with no trace
    // (no `hookSeen`: no census, metrics or attention).
    if (entry && this.options.roster.isIgnored(entry.record)) return [];
    if (entry) {
      this.own.touch(entry, touched, now);
    } else {
      const place =
        meta.cwd === undefined
          ? null
          : this.options.roster.membership.admit(
              meta.cwd,
              this.options.roster.roots(),
              this.hostViews.has(meta.session_id) === false,
            );
      if (!place) return [];
      // H1 creates on `SessionStart`; H3 on any other hook but `SessionEnd` with a live PID.
      if (event === "SessionStart" || (event !== "SessionEnd" && this.pidAlive(signal.pid))) {
        entry = this.createFromHook(meta.session_id, place, signal);
        created = true;
        touched.set(meta.session_id, { entry, before: null, wireBefore: null, wasInRoster: false });
      }
    }
    this.lastHookAt = now;
    const pollSoon = entry ? this.hookRows(entry, signal, created) : false;
    const changes: Change[] = this.own.finish(touched, now);
    if (pollSoon) changes.push({ kind: "pollSoon" });
    changes.push({ kind: "hookSeen", event, fields: [...signal.fields] });
    return changes;
  }

  /** H1–H15 for a session the hub knows (or just created); true when a poll is due soon. */
  private hookRows(entry: ClaudeEntry, signal: HookSignal, created: boolean): boolean {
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
      } else if (!created && signal.pid !== null && signal.pid !== record.pid) {
        // H2: a live session under a new PID; its state is unchanged (e.g. `source=compact`).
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
      if (notification && !created) record.prompted = promptedBefore;
      this.trackHookIdle(entry, signal);
      this.trackBackground(entry, signal);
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
    if (b.started && (set.has(b.started.id) || set.size < BACKGROUND_MAX)) {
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
      case "StopFailure": // H14
        if (!main) return false;
        if (meta.prompt_id !== undefined) entry.lastStoppedPromptId = meta.prompt_id;
        entry.openTools.clear();
        this.setState(entry, "idle", null, now);
        // A1: hooks do not fire on interrupted turns, so a StopFailure is an error end.
        if (signal.event === "StopFailure") this.setAlert(entry, TURN_ERROR, now);
        return false;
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
    const roots = this.options.roster.roots();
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
        : this.options.roster.membership.admit(row.cwd, roots, !this.hostViews.has(sessionId));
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
    touched: TouchedSessions,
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
    touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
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
    if (expected) record.removedAt = null;
    else this.markRest(entry);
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
    this.followRow(record, row);
    const polled = this.mapRow(row);
    if (!polled) return; // P8
    const mapped = this.settledPoll(entry, polled);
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

  /** Rows A1–A3 (AD-58): the session's mark, set with its time or cleared. */
  private setAlert(entry: ClaudeEntry, alert: string | null, now: number): void {
    const { record } = entry;
    if (record.alert === alert) return;
    record.alert = alert;
    record.alertAt = alert === null ? null : now;
  }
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
    titles: { hook: null, custom: null },
    modelRead: null,
    effortRead: null,
    record,
    missCount: 0,
    probeDeadCount: 0,
    lastStateHookMono: Number.NEGATIVE_INFINITY,
    tombstone: null,
    openTools: new Map(),
    closedToolIds: new RecentIds(),
    waitOwner: null,
    lastStoppedPromptId: null,
    hookIdle: false,
    hubInterrupt: false,
    toolErrorAt: null,
    background: new Map(),
    backgroundSince: 0,
    rest: null,
  };
}
