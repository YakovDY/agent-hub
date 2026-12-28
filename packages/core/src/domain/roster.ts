/**
 * The roster store (AD-25, AD-26, FB-15): every provider's sessions in one map, the roster
 * window, removal and the sweep, and the wire form of a session. It knows no provider's rules.
 * A provider gets `OwnSessions`, a handle that sees and changes only its own sessions, and
 * builds its rules on it; Claude's are `providers/claude/sessions.ts`. A configured plugin has
 * no rules of its own: it reports a full picture, and `report` stores it (the narrow form of
 * the same store).
 *
 * Every state change is synchronous and ends in `finish`, which makes the changes the sink
 * commits (AD-25).
 *
 * Rows and reports whose `cwd` is under no registered root (and whose `sessionId` is unknown)
 * are dropped in the same tick: they are never stored, logged, evented, counted or kept,
 * beyond the realpath cache in `Membership` (AD-4).
 */
import type {
  ActivityKind,
  EndReason,
  Health,
  Holder,
  Origin,
  Session,
  SessionState,
  SteerCapabilities,
  SubagentCounts,
} from "@agent-hub/contract";
import type { Logger } from "../log.ts";
import { type SessionRecord, toWireSession, unseenTurnEndAtOf } from "../store/sessions.ts";
import { activityKindOf } from "./activity.ts";
import type { Stamp } from "./clock.ts";
import { foreignRelativeCwd } from "./foreign-paths.ts";
import { isInIgnoredFolder, Membership, type Root } from "./membership.ts";

/** States a session may be removed in (AD-26); R1 clears `removed` on leaving them for work. */
const RESTING_STATES: ReadonlySet<SessionState> = new Set(["idle", "asleep", "ended"]);
const WORKING_STATES: ReadonlySet<SessionState> = new Set(["working", "waiting"]);
/** `historyDays` default (arch-epic Config), as ms. */
export const DEFAULT_HISTORY_MS = 90 * 24 * 3_600_000;

/** What `restore` found: unknown, or the record after clearing a removal (FB-90). */
export type RestoreResultPrevious = {
  removedAt: number | null;
  lastActivityAt: number;
  stateSince: number;
  restoredAt: number | undefined;
  prompted: boolean | null;
};
export type RestoreResult =
  | "not_found"
  | {
      record: SessionRecord;
      /** Nothing was removed: the call changed nothing. */
      changed: boolean;
      /** The fields `restore` moved, as they were (for `undoRestore`). */
      previous: RestoreResultPrevious;
    };

/** One session flagged by `removeAsleep`. */
export interface RemoveAsleepEntry {
  record: SessionRecord;
  previousRemovedAt: number | null;
  /** `restoredAt` before the flag (for the rollback). */
  previousRestoredAt: number | undefined;
  visible: boolean;
}

/** What `remove` found: the session is unknown, busy, or now flagged removed. */
export type RemoveResult =
  | "not_found"
  | "active"
  | {
      /** The record after removal (written through by the caller). */
      record: SessionRecord;
      /** It was in the roster at `now`, just before the call. */
      wasInRoster: boolean;
      /**
       * `removedAt` before the call: null means this call set the flag, so
       * `session.removed {user}` is sent; it also undoes a failed write.
       */
      previousRemovedAt: number | null;
      previousRestoredAt: number | undefined;
    };

/** A stored session: the record plus whatever memory-only fields its provider keeps. */
export interface RosterEntry {
  record: SessionRecord;
  /**
   * FB-90, memory only: when the user restored the session. A provider's later item may carry
   * older times or a ghost `removed: true` from before the restore (a start and end with no work
   * puts the old times back); they are clamped to this time and the removal is ignored, until
   * the user removes the session again or the sweep does.
   */
  restoredAt?: number;
}

export type Change =
  | {
      kind: "session";
      /** The record after the signal; written through by the sink. */
      record: SessionRecord;
      session: Session;
      /** `added`: it entered the roster; `updated`: a wire field of a roster session changed. */
      event: "added" | "updated" | "none";
    }
  | { kind: "health"; health: Health }
  /** A roster session left the roster without a session change (the sweep's `aged_out`). */
  | {
      kind: "removed";
      sessionId: string;
      projectId: string;
      reason: "user" | "aged_out";
    };

export interface Touched {
  entry: RosterEntry;
  /** JSON of the record before the signal; null for a session created by it. */
  before: string | null;
  wireBefore: string | null;
  wasInRoster: boolean;
  /** FB-83: the user removed it on the machine it belongs to; the removal says so. */
  byUser?: boolean;
}

export type TouchedSessions = Map<string, Touched>;

/** What the router says about a session of a provider that offers no control (FB-15). */
export const WATCH_ONLY: SteerCapabilities = {
  message: false,
  interrupt: false,
  continue: false,
  stop: false,
  reason: "watch_only",
};

/** What a built-in provider adds to the wire form of its sessions. */
export interface ProviderView {
  /** `steer`, and overrides of stored fields (Claude: the second writer's state, FB-8). */
  wire(record: SessionRecord): Pick<Session, "steer"> & Partial<Session>;
  /** `Session.warning`, recomputed in `finish` for every touched session. */
  warning(record: SessionRecord): string | null;
}

/**
 * FB-49: the record fields of a provider plugin's `session.upsert` (the runtime strips the
 * memory-only ones: steer, model, effort, background tasks, tool error, context, suggestion,
 * warning).
 * Absent = unchanged, `null` = cleared. Times are epoch ms.
 */
export interface ProviderUpsert {
  cwd?: string;
  state?: SessionState;
  waitingFor?: string | null;
  activity?: { kind: ActivityKind; tool: string | null } | null;
  title?: string | null;
  pid?: number | null;
  live?: boolean;
  origin?: Origin;
  holder?: Holder;
  endReason?: EndReason | null;
  startedAt?: number | null;
  /** FB-113: the conversation's first start; the first value stays. */
  createdAt?: number | null;
  /** P4b-1: fact time; replaces the receive time for the derived times. */
  at?: number;
  /** P4b-1: explicit times win over the derived ones. */
  stateSince?: number;
  activitySince?: number;
  lastActivityAt?: number;
  lastTurnEndAt?: number | null;
  alert?: string | null;
  alertAt?: number | null;
  kind?: string | null;
  backgroundId?: string | null;
  backgroundState?: string | null;
  prompted?: boolean;
  /** `true`: ghost-remove a not-live session; `false`: clear the removal. */
  removed?: boolean;
  /** P4b-2b: the agent started work then: clears a removal older than it. */
  workedAt?: number;
  /** P4b-2b: placed at first sight even inside an ignored folder (FB-50). */
  hubOwned?: boolean;
  lastHookAt?: number | null;
  /**
   * FB-83: set by the runtime, and only by it, for every upsert of an `ownsProjects` package: the
   * session is one of another computer. It is placed by `projectRemoteId`, never by its `cwd`, and
   * no path rule of this computer reads that `cwd` (AD-119).
   */
  machine?: MachineFacts;
}

/** What only another computer's session says (FB-83). */
export interface MachineFacts {
  projectRemoteId?: string;
  relativeCwd?: string;
  /** The user removed it on that computer. */
  removedByUser?: boolean;
  /** The turn end seen on that computer; counts at first sight only. */
  seenTurnEndAt?: number;
}

/** A machine's session whose project the core does not know yet. */
interface Waiting {
  provider: string;
  data: ProviderUpsert;
  apply: (() => void) | undefined;
}

/** More waiting sessions than this are dropped at once. */
const WAITING_MAX = 5000;

/** What the sweeps read of a registered project (FB-50). */
export interface ProjectSettings {
  projectId: string;
  ignoredFolders?: readonly string[];
  sleepSweepMs?: number | null;
}

/** One item of `applyBatch`: the upsert or ended fact, with its memory-only part. */
export type ProviderBatchItem =
  | { kind: "upsert"; sessionId: string; data: ProviderUpsert; apply?: () => void }
  | {
      kind: "ended";
      sessionId: string;
      data: { state: "asleep" | "ended"; endReason?: EndReason };
      apply?: () => void;
    };

/** One provider's sessions: it cannot see or change another provider's. */
export interface OwnSessions<E extends RosterEntry> {
  get(sessionId: string): E | undefined;
  all(): Iterable<E>;
  /** Throws when the id exists (a provider only adds sessions it has not stored). */
  add(entry: E): void;
  touch(entry: E, touched: TouchedSessions, now: number): void;
  finish(touched: TouchedSessions, now: number): Change[];
}

export interface RosterOptions {
  /** Registered roots of this computer, read when a signal is applied (never cached across signals). */
  roots: () => readonly Root[];
  /** FB-83: every project's sweep and ignore settings, machines' included; default `roots`. */
  settings?: () => readonly ProjectSettings[];
  /** FB-83: the project a machine calls `remoteId`, or null; its root is that computer's. */
  foreignProject?: (owner: string, remoteId: string) => { projectId: string; root: string } | null;
  /** FB-83: the sleep sweep leaves this project alone now (its machine is not online). */
  sweepPaused?: (projectId: string) => boolean;
  rosterWindowMs: number;
  /** `historyDays` as ms: the sweep drops not-live sessions older than this from memory. */
  historyMs?: number;
  membership?: Membership;
  log?: Logger;
}

/**
 * R1 and the state fields of a state change: a move from idle, asleep or ended to working or
 * waiting clears a removal; `stateSince` and `lastActivityAt` move on a change; `waitingFor`
 * is kept only while waiting.
 */
export function moveState(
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

export class Roster {
  private readonly options: RosterOptions;
  /** Registered roots, read when a signal is applied. */
  readonly roots: () => readonly Root[];
  readonly membership: Membership;
  private readonly entries = new Map<string, RosterEntry>();
  private readonly views = new Map<string, ProviderView>();
  /**
   * P4b-3: sessions whose last batch item failed, with whether clients had them before it. Their
   * memory may be half changed and nothing of it was stored or published, so the next touch
   * counts as a change whatever the item says.
   */
  private readonly unsent = new Map<string, boolean>();
  /** FB-83: machines' sessions that wait for their project's report. */
  private readonly waiting = new Map<string, Waiting>();
  /**
   * Wall time of the previous sweep (or of `load`): a session in the roster then and outside
   * it at the next sweep has aged out.
   */
  private lastSweepWall: number | null = null;
  /** FB-50: ignored folders per project, read from `roots` on first use after `settingsChanged`. */
  private ignoredCache: Map<string, readonly string[]> | null = null;
  private attentionCount: (sessionId: string) => number = () => 0;
  private artifactCount: (sessionId: string) => number = () => 0;
  private subagentCounts: (sessionId: string) => SubagentCounts = () => ({
    running: 0,
    silent: 0,
    flagged: 0,
  });

  constructor(options: RosterOptions) {
    this.options = options;
    this.roots = options.roots;
    this.membership = options.membership ?? new Membership();
  }

  /**
   * A built-in provider's handle on its own sessions, with the view that shapes their wire form
   * and warning. A provider without a view (a configured plugin) is `WATCH_ONLY` with no
   * warning.
   */
  provider<E extends RosterEntry>(id: string, view: ProviderView): OwnSessions<E> {
    this.views.set(id, view);
    return this.scoped<E>(id);
  }

  private scoped<E extends RosterEntry>(id: string): OwnSessions<E> {
    return {
      get: (sessionId) => {
        const entry = this.entries.get(sessionId);
        return entry !== undefined && entry.record.provider === id ? (entry as E) : undefined;
      },
      all: () => this.ownEntries<E>(id),
      add: (entry) => {
        const { sessionId, provider } = entry.record;
        if (provider !== id) throw new Error("provider_mismatch");
        if (this.entries.has(sessionId)) throw new Error("session_exists");
        this.entries.set(sessionId, entry);
      },
      touch: (entry, touched, now) => this.touch(entry, touched, now),
      finish: (touched, now) => this.finish(touched, now),
    };
  }

  private *ownEntries<E extends RosterEntry>(id: string): IterableIterator<E> {
    for (const entry of this.entries.values()) {
      if (entry.record.provider === id) yield entry as E;
    }
  }

  /**
   * Loads stored sessions (boot): the entries each provider built from its rows. `now` starts
   * the sweep's bookkeeping: a session already outside the window at load is not in the
   * snapshot and gets no `aged_out` event.
   */
  load(entries: readonly RosterEntry[], now: number): void {
    for (const entry of entries) this.entries.set(entry.record.sessionId, entry);
    this.lastSweepWall = now;
  }

  /** The entry of a session of any provider. */
  entry(sessionId: string): RosterEntry | undefined {
    return this.entries.get(sessionId);
  }

  /**
   * The attention domain's open-request count per session (E03); set once at boot, after the
   * domain exists. Zero until then.
   */
  setAttentionCounter(count: (sessionId: string) => number): void {
    this.attentionCount = count;
  }

  /**
   * The artifact index's count per session (E02 story 6); set once at boot, after the artifact
   * service exists. Zero until then.
   */
  setArtifactCounter(count: (sessionId: string) => number): void {
    this.artifactCount = count;
  }

  /**
   * The watchdog domain's subagent counts per session (E04 AD-69); set once at boot, after the
   * domain exists. Zeros until then.
   */
  setSubagentCounter(counts: (sessionId: string) => SubagentCounts): void {
    this.subagentCounts = counts;
  }

  /** Whether a known session is in the roster window at `now` (removed ones never are). */
  isInRoster(sessionId: string, now: number): boolean {
    const entry = this.entries.get(sessionId);
    return entry !== undefined && this.inRoster(entry.record, now);
  }

  /** What the router says about a session: its provider's `steer`, else `WATCH_ONLY`. */
  steer(record: SessionRecord): SteerCapabilities {
    return this.views.get(record.provider)?.wire(record).steer ?? WATCH_ONLY;
  }

  /**
   * The wire session: the stored fields plus what the session's provider adds (`steer`, AD-40,
   * and any overridden field), the attention domain's `attentionCount` (E03), the artifact
   * index's `artifactCount` and the watchdog's `subagentCounts`.
   */
  wire(record: SessionRecord): Session {
    const view = this.views.get(record.provider);
    return {
      ...toWireSession(record),
      ...(view ? view.wire(record) : { steer: WATCH_ONLY }),
      attentionCount: this.attentionCount(record.sessionId),
      artifactCount: this.artifactCount(record.sessionId),
      subagentCounts: this.subagentCounts(record.sessionId),
    };
  }

  /**
   * The wire form of a roster session after a change outside its record (its attention count),
   * for a `session.updated`; null when the session is unknown or not in the roster at `now`
   * (removed and aged-out sessions are never evented).
   */
  wireIfInRoster(sessionId: string, now: number): Session | null {
    const entry = this.entries.get(sessionId);
    if (!entry || !this.inRoster(entry.record, now)) return null;
    return this.wire(entry.record);
  }

  /** The wire form of a known session, or null. */
  wireSession(sessionId: string): Session | null {
    const entry = this.entries.get(sessionId);
    return entry ? this.wire(entry.record) : null;
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * FB-108: the wire form of every session that may be at work: live, working or waiting, in the
   * roster or not (a removed session whose process still runs works all the same).
   */
  possiblyAtWork(): Session[] {
    return [...this.entries.values()]
      .map((entry) => entry.record)
      .filter((record) => record.live || record.state === "working" || record.state === "waiting")
      .map((record) => this.wire(record));
  }

  /** FB-123: the project's sessions that are removed from the list and still live. */
  removedLive(projectId: string): SessionRecord[] {
    return [...this.entries.values()]
      .map((entry) => entry.record)
      .filter((one) => one.projectId === projectId && one.live && one.removedAt !== null);
  }

  /** Live sessions (the load sampler's `live_sessions`). */
  liveCount(): number {
    let count = 0;
    for (const { record } of this.entries.values()) if (record.live) count += 1;
    return count;
  }

  /** AD-26: not removed, and live or active within the roster window. */
  inRoster(record: SessionRecord, now: number): boolean {
    return this.inWindow(record, now) && !this.isIgnored(record);
  }

  private inWindow(record: SessionRecord, now: number): boolean {
    return (
      record.removedAt === null &&
      (record.live || record.lastActivityAt >= now - this.options.rosterWindowMs)
    );
  }

  /**
   * FB-50: the session lies inside one of its project's ignored folders, so it is not in the
   * roster (no event, no attention, no snapshot row). A session the hub launched or hosts
   * (`origin` hub, holder host) is never ignored.
   */
  isIgnored(record: SessionRecord, folders?: readonly string[]): boolean {
    if (record.origin === "hub" || record.holder === "host") return false;
    return isInIgnoredFolder(record.relativeCwd, folders ?? this.ignoredOf(record.projectId));
  }

  private ignoredOf(projectId: string): readonly string[] {
    if (this.ignoredCache === null) {
      this.ignoredCache = new Map(
        this.settings().map((project) => [project.projectId, project.ignoredFolders ?? []]),
      );
    }
    return this.ignoredCache.get(projectId) ?? [];
  }

  private settings(): readonly ProjectSettings[] {
    return this.options.settings?.() ?? this.roots();
  }

  /** FB-83: a machine's report changed a project's ignored folders: read them again. */
  settingsStale(): void {
    this.ignoredCache = null;
  }

  /**
   * FB-50: a project's ignored folders changed (the store already holds the new list;
   * `previous` is the old one). Sessions that became ignored leave the roster
   * (`removed {aged_out}`, which never closes an open page); sessions that came back are
   * `added`. Nothing is deleted: the rows and history stay.
   */
  settingsChanged(projectId: string, previous: readonly string[], now: number): Change[] {
    this.ignoredCache = null;
    const changes: Change[] = [];
    for (const { record } of this.entries.values()) {
      if (record.projectId !== projectId) continue;
      const wasIn = this.inWindow(record, now) && !this.isIgnored(record, previous);
      const isIn = this.inRoster(record, now);
      if (wasIn && !isIn) {
        changes.push({
          kind: "removed",
          sessionId: record.sessionId,
          projectId,
          reason: "aged_out",
        });
      } else if (!wasIn && isIn) {
        changes.push({ kind: "session", record, session: this.wire(record), event: "added" });
      }
    }
    return changes;
  }

  /**
   * FB-50 auto-sweep: flags every not-live session that has been `asleep` for at least its
   * project's `sleepSweepMs` as removed, exactly like `removeAsleep`. Never a session with an
   * unseen turn end (FB-26) or an open attention request; never when the project's setting is
   * null (never). Returns the newly flagged records; `visible` as in `removeAsleep`.
   */
  sweepAsleep(now: number, openRequests: (sessionId: string) => number): RemoveAsleepEntry[] {
    const limits = new Map<string, number>();
    for (const project of this.settings()) {
      if (typeof project.sleepSweepMs === "number") {
        limits.set(project.projectId, project.sleepSweepMs);
      }
    }
    const flagged: RemoveAsleepEntry[] = [];
    for (const entry of this.entries.values()) {
      const { record } = entry;
      const limit = limits.get(record.projectId);
      if (limit === undefined || record.live || record.state !== "asleep") continue;
      if (record.removedAt !== null || now - record.stateSince < limit) continue;
      // FB-83: a sleeping computer's sessions are not swept: they come back as they were.
      if (this.options.sweepPaused?.(record.projectId) === true) continue;
      if (unseenTurnEndAtOf(record) !== null || openRequests(record.sessionId) > 0) continue;
      const visible =
        this.inRoster(record, now) ||
        (this.lastSweepWall !== null && this.inRoster(record, this.lastSweepWall));
      const previousRestoredAt = entry.restoredAt;
      record.removedAt = now;
      entry.restoredAt = undefined;
      record.updatedAt = now;
      flagged.push({ record: { ...record }, previousRemovedAt: null, previousRestoredAt, visible });
    }
    return flagged;
  }

  /** The roster at `now`, newest activity first. */
  rosterSessions(now: number): Session[] {
    return [...this.entries.values()]
      .map((entry) => entry.record)
      .filter((record) => this.inRoster(record, now))
      .sort(
        (a, b) =>
          b.lastActivityAt - a.lastActivityAt ||
          (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
      )
      .map((record) => this.wire(record));
  }

  /**
   * Drops every session of a removed project from memory (its rows went with the project).
   * What is reported about them later lies outside every root and is dropped.
   */
  forgetProject(projectId: string): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.record.projectId !== projectId) continue;
      this.entries.delete(sessionId);
      this.unsent.delete(sessionId);
    }
  }

  /**
   * FB-83: places the sessions of `provider` that waited for a project report. One whose project is
   * still unknown is dropped, with one log line for all of them.
   */
  placeWaiting(provider: string, at: Stamp): Change[] {
    const touched: TouchedSessions = new Map();
    let dropped = 0;
    for (const [sessionId, one] of [...this.waiting]) {
      if (one.provider !== provider) continue;
      this.waiting.delete(sessionId);
      this.upsertInto(touched, provider, sessionId, one.data, at, one.apply);
      if (this.waiting.delete(sessionId)) dropped += 1;
    }
    if (dropped > 0) {
      this.options.log?.warn("session_project_unknown", { provider, count: dropped });
    }
    return this.finish(touched, at.wall);
  }

  /** FB-83: a removed machine's waiting sessions are forgotten. */
  forgetWaiting(provider: string): void {
    for (const [sessionId, one] of this.waiting) {
      if (one.provider === provider) this.waiting.delete(sessionId);
    }
  }

  /**
   * `sessions.remove` (AD-26): flags a resting session (idle, asleep or ended) as removed.
   * A session that is already removed keeps its first `removedAt`. Only the hub's flag
   * changes; nothing reaches the agent, its process or its files. Row R1 clears it.
   */
  remove(sessionId: string, now: number): RemoveResult {
    const entry = this.entries.get(sessionId);
    if (!entry) return "not_found";
    const { record } = entry;
    if (!RESTING_STATES.has(record.state)) return "active";
    const wasInRoster = this.inRoster(record, now);
    const previousRemovedAt = record.removedAt;
    if (record.removedAt === null) {
      record.removedAt = now;
      record.updatedAt = now;
    }
    const previousRestoredAt = entry.restoredAt;
    entry.restoredAt = undefined;
    return { record: { ...record }, wasInRoster, previousRemovedAt, previousRestoredAt };
  }

  /**
   * `sessions.restore` (FB-90): clears the removal of a session the hub holds, live or not;
   * idempotent. `lastActivityAt` becomes at least `now` for every session (the window is counted
   * from it, so a session older than the window is visible; for a live one the stored time also
   * carries the restore across a core restart). A not-live asleep session also gets `stateSince`
   * of at least `now` (the project's sleep sweep counts from it). A session that never prompted
   * gets `prompted` unknown, so the start-up ghost cleanup does not remove it again.
   */
  restore(sessionId: string, now: number): RestoreResult {
    const entry = this.entries.get(sessionId);
    if (!entry) return "not_found";
    const { record } = entry;
    const previous = {
      removedAt: record.removedAt,
      lastActivityAt: record.lastActivityAt,
      stateSince: record.stateSince,
      restoredAt: entry.restoredAt,
      prompted: record.prompted,
    };
    if (record.removedAt === null) return { record: { ...record }, changed: false, previous };
    record.removedAt = null;
    // Live sessions too: the stored time then carries the restore across a core restart.
    record.lastActivityAt = Math.max(record.lastActivityAt, now);
    if (!record.live && record.state === "asleep") {
      record.stateSince = Math.max(record.stateSince, now);
    }
    // A prompt-less session is a ghost to the start-up cleanup (`removePromptlessGhosts`); unknown
    // (null) is not, unless it also lived under a minute, which the bumped time rules out.
    if (record.prompted === false) record.prompted = null;
    entry.restoredAt = now;
    record.updatedAt = now;
    return { record: { ...record }, changed: true, previous };
  }

  /** Undoes `restore` when its write-through failed. */
  undoRestore(sessionId: string, previous: RestoreResultPrevious): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.restoredAt = previous.restoredAt;
    entry.record.prompted = previous.prompted;
    entry.record.removedAt = previous.removedAt;
    entry.record.lastActivityAt = previous.lastActivityAt;
    entry.record.stateSince = previous.stateSince;
  }

  /**
   * `sessions.removeAsleep` (FB-13): flags every not-live asleep/ended session of the project
   * as removed (in or out of the roster window). Returns only the newly flagged records;
   * `visible` says whether clients could still hold the row (in the roster at `now` or at the
   * last sweep), so `session.removed` goes out for those.
   */
  removeAsleep(projectId: string, now: number): RemoveAsleepEntry[] {
    const flagged: RemoveAsleepEntry[] = [];
    for (const entry of this.entries.values()) {
      const { record } = entry;
      if (record.projectId !== projectId || record.live) continue;
      if (record.state !== "asleep" && record.state !== "ended") continue;
      if (record.removedAt !== null) continue;
      const visible =
        this.inRoster(record, now) ||
        (this.lastSweepWall !== null && this.inRoster(record, this.lastSweepWall));
      const previousRestoredAt = entry.restoredAt;
      record.removedAt = now;
      entry.restoredAt = undefined;
      record.updatedAt = now;
      flagged.push({ record: { ...record }, previousRemovedAt: null, previousRestoredAt, visible });
    }
    return flagged;
  }

  /**
   * `sessions.markSeen` and a hub message (FB-26): moves the seen turn end up to `turnEndAt`
   * (null: to the latest turn end), never past the latest turn end and never back. Returns
   * `not_found`, or the record after and the seen point before (for an undo), with `changed`
   * false when the seen point did not move.
   */
  markSeen(
    sessionId: string,
    turnEndAt: number | null,
  ): "not_found" | { record: SessionRecord; previous: number | null; changed: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry) return "not_found";
    const { record } = entry;
    const previous = record.seenTurnEndAt;
    const latest = record.lastTurnEndAt;
    if (latest === null) return { record: { ...record }, previous, changed: false };
    const target = Math.min(turnEndAt ?? latest, latest);
    if (previous !== null && previous >= target) {
      return { record: { ...record }, previous, changed: false };
    }
    record.seenTurnEndAt = target;
    return { record: { ...record }, previous, changed: true };
  }

  /**
   * FB-57 `sessions.rename`: sets (or, with null, clears) the hub's own title. Returns
   * `not_found`, or the record after and the title before (for an undo); `changed` is false
   * when the title was already that.
   */
  setHubTitle(
    sessionId: string,
    hubTitle: string | null,
  ): "not_found" | { record: SessionRecord; previous: string | null; changed: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry) return "not_found";
    const { record } = entry;
    const previous = record.hubTitle;
    if (previous === hubTitle) return { record: { ...record }, previous, changed: false };
    record.hubTitle = hubTitle;
    return { record: { ...record }, previous, changed: true };
  }

  /** Undoes `setHubTitle` when its write-through failed. */
  restoreHubTitle(sessionId: string, hubTitle: string | null): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.record.hubTitle = hubTitle;
  }

  /** Undoes `markSeen` when its write-through failed (memory stays equal to the store). */
  restoreSeen(sessionId: string, seenTurnEndAt: number | null): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.record.seenTurnEndAt = seenTurnEndAt;
  }

  /** Undoes `remove` when its write-through failed (memory stays equal to the store). */
  restoreRemovedAt(sessionId: string, removedAt: number | null, restoredAt?: number): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.record.removedAt = removedAt;
    entry.restoredAt = restoredAt;
  }

  /**
   * The roster sweep (AD-26; every 5 min since FB-13). A session in the roster at the previous sweep (or load) and
   * outside it now gets `removed {aged_out}`; its row stays (history). Then memory drops
   * not-live sessions whose `lastActivityAt` is older than `historyMs`, the rule retention
   * applies to stored rows. Removed and live sessions never age out of the window here:
   * removed ones already left it, live ones stay in it.
   */
  sweep(stamp: Stamp): Change[] {
    const at = stamp.wall;
    const since = this.lastSweepWall;
    const changes: Change[] = [];
    if (since !== null) {
      for (const { record } of this.entries.values()) {
        if (this.inRoster(record, since) && !this.inRoster(record, at)) {
          changes.push({
            kind: "removed",
            sessionId: record.sessionId,
            projectId: record.projectId,
            reason: "aged_out",
          });
        }
      }
    }
    const cutoff = at - (this.options.historyMs ?? DEFAULT_HISTORY_MS);
    let pruned = 0;
    for (const [sessionId, { record }] of this.entries) {
      if (!record.live && record.lastActivityAt < cutoff) {
        this.entries.delete(sessionId);
        this.unsent.delete(sessionId);
        pruned += 1;
      }
    }
    this.lastSweepWall = at;
    if (changes.length > 0 || pruned > 0) {
      this.options.log?.info("roster_swept", { agedOut: changes.length, pruned });
    }
    return changes;
  }

  // --- provider plugins (FB-15) ------------------------------------------------------------

  /**
   * FB-49: one `session.upsert` of a v2 plugin (`coreSessionId` already carries the provider's
   * prefix). A new session needs `cwd`, `state` and membership (anything else leaves no trace);
   * project and `cwd` are fixed at first sight. Absent field = unchanged, `null` = cleared. While
   * working, an absent `activity` after a state change means `thinking` (AD-110).
   */
  upsert(
    provider: string,
    coreSessionId: string,
    data: ProviderUpsert,
    at: Stamp,
    /** Memory-only changes of the provider's view, applied after the session is touched so they are evented. */
    apply?: () => void,
  ): Change[] {
    const touched: TouchedSessions = new Map();
    this.upsertInto(touched, provider, coreSessionId, data, at, apply);
    return this.finish(touched, at.wall);
  }

  /**
   * P4b-1: several facts of one signal through the same logic, one shared touched map and one
   * `finish`, so the sink commits them as one transaction under one origin. P4b-3: an item that
   * throws is isolated: the others still commit, nothing of the failed session goes out, and
   * `onError` hears its id (the runtime then asks the plugin to send it again, whole).
   */
  applyBatch(
    provider: string,
    items: readonly ProviderBatchItem[],
    at: Stamp,
    onError?: (sessionId: string, error: unknown) => void,
  ): Change[] {
    const touched: TouchedSessions = new Map();
    const fail = (sessionId: string, error: unknown) => {
      const record = this.entries.get(sessionId)?.record;
      if (record) {
        const had =
          touched.get(sessionId)?.wasInRoster ??
          this.unsent.get(sessionId) ??
          this.inRoster(record, at.wall);
        this.unsent.set(sessionId, had);
      }
      touched.delete(sessionId);
      this.options.log?.error("roster_batch_item_failed", {
        provider,
        name: error instanceof Error ? error.name : "unknown",
      });
      onError?.(sessionId, error);
    };
    for (const item of items) {
      try {
        if (item.kind === "upsert") {
          this.upsertInto(touched, provider, item.sessionId, item.data, at, item.apply);
        } else {
          this.endedInto(touched, provider, item.sessionId, item.data, at, item.apply);
        }
      } catch (error) {
        fail(item.sessionId, error);
      }
    }
    return this.finish(touched, at.wall, fail);
  }

  /** P4b-1: copies of a provider's stored records (the `sessions.seed` source). */
  recordsOf(provider: string): SessionRecord[] {
    const records: SessionRecord[] = [];
    for (const entry of this.ownEntries(provider)) records.push({ ...entry.record });
    return records;
  }

  private upsertInto(
    touched: TouchedSessions,
    provider: string,
    coreSessionId: string,
    data: ProviderUpsert,
    stamp: Stamp,
    apply?: () => void,
  ): void {
    const own = this.scoped<RosterEntry>(provider);
    const wall = stamp.wall;
    /** Derived times count from the fact, not from its receipt. */
    const now = data.at ?? wall;
    let entry = own.get(coreSessionId);
    if (entry === undefined && this.entries.has(coreSessionId)) return;
    if (entry) {
      own.touch(entry, touched, wall);
    } else {
      const early = this.waiting.get(coreSessionId);
      if (early) {
        // A later fact of a waiting session: the newest of each field counts.
        const { apply: first } = early;
        const second = apply;
        data = { ...early.data, ...data };
        apply = () => {
          first?.();
          second?.();
        };
      }
      if (data.cwd === undefined || data.state === undefined) return;
      // FB-83 (AD-119): a machine's `cwd` is never admitted, resolved or compared here.
      const place = data.machine
        ? this.placeForeign(provider, data.cwd, data.machine)
        : this.membership.admit(data.cwd, this.roots(), data.hubOwned !== true);
      if (!place) {
        if (data.machine?.projectRemoteId !== undefined && this.waiting.size < WAITING_MAX) {
          this.waiting.set(coreSessionId, { provider, data, apply });
        }
        return;
      }
      this.waiting.delete(coreSessionId);
      entry = this.createFromProvider(coreSessionId, provider, place, now);
      // FB-83: a newly paired computer does not bring a mark for every turn read long ago.
      entry.record.seenTurnEndAt = data.machine?.seenTurnEndAt ?? null;
      own.add(entry);
      touched.set(coreSessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
    }
    apply?.();
    const { record } = entry;
    const stateBefore = record.state;
    if (data.state !== undefined || data.waitingFor !== undefined) {
      moveState(
        record,
        data.state ?? record.state,
        data.waitingFor === undefined ? record.waitingFor : data.waitingFor,
        now,
      );
    }
    if (data.live !== undefined) record.live = data.live;
    else if (data.state === "asleep" || data.state === "ended") record.live = false;
    // `live` absent with a state: any state but asleep/ended means live (the v2 contract's rule),
    // so a plugin back after a crash or switch-off makes its sessions live again.
    else if (data.state !== undefined) record.live = true;
    if (data.pid !== undefined) record.pid = data.pid;
    if (data.title !== undefined) record.title = data.title;
    if (data.origin !== undefined) record.origin = data.origin;
    if (data.holder !== undefined) record.holder = data.holder;
    if (data.endReason !== undefined) record.endReason = data.endReason;
    if (data.startedAt !== undefined) record.startedAt = data.startedAt;
    if (data.createdAt != null && record.createdAt == null) record.createdAt = data.createdAt;
    if (data.alert !== undefined) record.alert = data.alert;
    if (data.alertAt !== undefined) record.alertAt = data.alertAt;
    if (data.kind !== undefined) record.kind = data.kind;
    if (data.backgroundId !== undefined) record.backgroundId = data.backgroundId;
    if (data.backgroundState !== undefined) record.backgroundState = data.backgroundState;
    // A restored session's `prompted` is unknown on purpose (see `restore`); the plugin's older
    // "never prompted" does not set it back.
    const keepUnknown =
      entry.restoredAt !== undefined && record.prompted === null && data.prompted === false;
    if (data.prompted !== undefined && !keepUnknown) record.prompted = data.prompted;
    let activity: { kind: ActivityKind; tool: string | null } | null = null;
    if (data.activity) activity = data.activity;
    else if (data.activity === null || record.state !== stateBefore) {
      activity = activityKindOf(record.state, null);
    }
    if (
      activity &&
      (activity.kind !== record.activityKind || activity.tool !== record.currentTool)
    ) {
      record.activityKind = activity.kind;
      record.currentTool = activity.tool;
      record.activitySince = now;
      record.lastActivityAt = now;
    }
    // Explicit times win over the derived ones.
    if (data.stateSince !== undefined) record.stateSince = data.stateSince;
    if (data.activitySince !== undefined) record.activitySince = data.activitySince;
    if (data.lastActivityAt !== undefined) record.lastActivityAt = data.lastActivityAt;
    // FB-90: times from before the user's restore do not undo it (a start and end with no work
    // puts the old ones back).
    if (entry.restoredAt !== undefined) {
      record.lastActivityAt = Math.max(record.lastActivityAt, entry.restoredAt);
      if (record.state === "asleep") {
        record.stateSince = Math.max(record.stateSince, entry.restoredAt);
      }
    }
    if (data.lastTurnEndAt !== undefined) record.lastTurnEndAt = data.lastTurnEndAt;
    // A live session is never ghost-removed; `finish` turns a new removal into `removed`.
    if (data.removed === true && !record.live && entry.restoredAt === undefined) {
      record.removedAt ??= now;
    } else if (data.removed === false) record.removedAt = null;
    // FB-83: a removal made on the machine itself; only a resting session can be removed there.
    if (
      data.machine?.removedByUser === true &&
      record.removedAt === null &&
      RESTING_STATES.has(record.state)
    ) {
      record.removedAt = now;
      entry.restoredAt = undefined;
      const one = touched.get(coreSessionId);
      if (one) one.byUser = true;
    }
    if (
      data.workedAt !== undefined &&
      record.removedAt !== null &&
      data.workedAt > record.removedAt
    ) {
      record.removedAt = null;
    }
    if (data.lastHookAt !== undefined) record.lastHookAt = data.lastHookAt;
  }

  /**
   * FB-49: one `session.ended` of a v2 plugin: a live session goes asleep or ended; an unknown one
   * is ignored; a known not-live one only has its view memory dropped (no change without memory,
   * as for a v1 `ended` report).
   */
  ended(
    provider: string,
    coreSessionId: string,
    data: { state: "asleep" | "ended"; endReason?: EndReason },
    at: Stamp,
    /** As for `upsert`: drops the session's view memory inside the same change. */
    apply?: () => void,
  ): Change[] {
    const touched: TouchedSessions = new Map();
    this.endedInto(touched, provider, coreSessionId, data, at, apply);
    return this.finish(touched, at.wall);
  }

  private endedInto(
    touched: TouchedSessions,
    provider: string,
    coreSessionId: string,
    data: { state: "asleep" | "ended"; endReason?: EndReason },
    at: Stamp,
    apply?: () => void,
  ): void {
    const own = this.scoped<RosterEntry>(provider);
    const entry = own.get(coreSessionId);
    if (!entry) {
      if (this.waiting.get(coreSessionId)?.provider === provider) {
        this.waiting.delete(coreSessionId);
      }
      return;
    }
    own.touch(entry, touched, at.wall);
    apply?.();
    if (entry.record.live) {
      this.providerGone(entry, data.state, at.wall);
      if (data.endReason !== undefined) entry.record.endReason = data.endReason;
    }
  }

  /**
   * The plugin is off: each of its live sessions goes asleep, like an `ended` report. Those in
   * `keep` stay (FB-94: the ones a `resume` plugin confirmed).
   */
  providerOff(provider: string, at: Stamp, keep?: ReadonlySet<string>): Change[] {
    const own = this.scoped<RosterEntry>(provider);
    const now = at.wall;
    const touched: TouchedSessions = new Map();
    for (const entry of own.all()) {
      if (!entry.record.live || keep?.has(entry.record.sessionId)) continue;
      own.touch(entry, touched, now);
      this.providerGone(entry, "asleep", now);
    }
    return own.finish(touched, now);
  }

  private placeForeign(
    owner: string,
    cwd: string,
    facts: MachineFacts,
  ): { projectId: string; cwd: string; relativeCwd: string } | null {
    if (facts.projectRemoteId === undefined) return null;
    const project = this.options.foreignProject?.(owner, facts.projectRemoteId) ?? null;
    if (project === null) return null;
    return {
      projectId: project.projectId,
      cwd,
      relativeCwd: facts.relativeCwd ?? foreignRelativeCwd(project.root, cwd),
    };
  }

  private providerGone(entry: RosterEntry, state: "asleep" | "ended", now: number): void {
    const { record } = entry;
    record.live = false;
    moveState(record, state, null, now);
  }

  private createFromProvider(
    sessionId: string,
    provider: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
  ): RosterEntry {
    const record: SessionRecord = {
      sessionId,
      provider,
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
      activityKind: "idle",
      activitySince: now,
      currentTool: null,
      live: true,
      pid: null,
      backgroundId: null,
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
    return { record };
  }

  // --- changes ---------------------------------------------------------------------------

  private touch(entry: RosterEntry, touched: TouchedSessions, now: number): void {
    const { sessionId } = entry.record;
    if (touched.has(sessionId)) return;
    const unsent = this.unsent.get(sessionId);
    if (unsent !== undefined) {
      this.unsent.delete(sessionId);
      touched.set(sessionId, { entry, before: "", wireBefore: "", wasInRoster: unsent });
      return;
    }
    touched.set(sessionId, {
      entry,
      before: JSON.stringify(entry.record),
      wireBefore: JSON.stringify(this.wire(entry.record)),
      wasInRoster: this.inRoster(entry.record, now),
    });
  }

  /**
   * One change per session whose record changed. Events only for roster sessions: entering
   * the roster is `added` (discovered, un-removed by R1, or back inside the window), staying
   * in it with another wire object is `updated`. Removed sessions are written but never
   * evented until R1 clears the flag.
   */
  private finish(
    touched: TouchedSessions,
    now: number,
    /** Hears a session whose change could not be built; absent: the error is thrown. */
    onError?: (sessionId: string, error: unknown) => void,
  ): Change[] {
    const changes: Change[] = [];
    for (const [sessionId, one] of [...touched]) {
      try {
        this.finishOne(one, now, changes);
      } catch (error) {
        if (!onError) throw error;
        onError(sessionId, error);
      }
    }
    return changes;
  }

  private finishOne(touched: Touched, now: number, changes: Change[]): void {
    const { entry, before, wireBefore, wasInRoster, byUser } = touched;
    const { record } = entry;
    record.warning = this.views.get(record.provider)?.warning(record) ?? null;
    const session = this.wire(record);
    // A change of `steer` alone is still a wire change.
    if (
      before !== null &&
      JSON.stringify(record) === before &&
      JSON.stringify(session) === wireBefore
    ) {
      return;
    }
    record.updatedAt = now;
    const isIn = this.inRoster(record, now);
    let event: "added" | "updated" | "none" = "none";
    if (isIn && !wasInRoster) event = "added";
    else if (isIn && JSON.stringify(session) !== wireBefore) event = "updated";
    changes.push({ kind: "session", record: { ...record }, session, event });
    // FB-34: a roster session that a signal flagged removed (a prompt-less ghost whose process
    // ended) leaves the roster like a swept one.
    // FB-88 follow-up: so does a session whose process ended with no work and whose
    // `lastActivityAt` went back outside the window (it was shown only while it ran).
    if (
      before !== null &&
      wasInRoster &&
      !isIn &&
      (record.removedAt !== null || !this.isIgnored(record))
    ) {
      changes.push({
        kind: "removed",
        sessionId: record.sessionId,
        projectId: record.projectId,
        reason: byUser && record.removedAt !== null ? "user" : "aged_out",
      });
    }
  }
}
