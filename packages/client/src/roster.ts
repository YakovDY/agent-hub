import {
  AttentionEventData,
  type AttentionSummary,
  type CoreOs,
  DEFAULT_HEALTH,
  type EventEnvelope,
  EventTypes,
  type Health,
  HealthUpdatedData,
  HubUpdatedData,
  MachineList,
  type Project,
  ProjectRegisteredData,
  ProjectRemovedData,
  ProjectUpdatedData,
  type ProviderInfo,
  ProviderUpdatedData,
  type ReadyFrame,
  type ResyncFrame,
  type Session,
  SessionAddedData,
  SessionRemovedData,
  SessionUpdatedData,
  type Snapshot,
  SubagentEventData,
  type SubagentSummary,
} from "@agent-hub/contract";
import type { ResumePosition, SocketStatus } from "./events.ts";
import { callAll } from "./listeners.ts";
import { type OnUnknown, readEventData, type Schema } from "./tolerant.ts";

/**
 * `idle` before start and after stop; `loading` until the first snapshot; `live` while
 * events apply in order; `resyncing` while a snapshot reloads after `resync` or a gap.
 */
export type RosterPhase = "idle" | "loading" | "live" | "resyncing";

/** The connection banner (arch-epic Web client); null hides it. */
export type Banner =
  | { kind: "connecting" }
  | { kind: "reconnecting"; attempt: number }
  | { kind: "resyncing" }
  | { kind: "stale" }
  | null;

export interface RosterState {
  epoch: string | null;
  /** Seq of the last event folded into `projects` and `sessions`. */
  seq: number;
  projects: readonly Project[];
  sessions: readonly Session[];
  /** The core's source health (the health banner shows while `agentsPoll` is failing). */
  health: Health;
  /** `core.startedAt` of the loaded snapshot (no-hook banner baseline); null before one. */
  coreStartedAt: string | null;
  /** FB-64: `core.version` of the loaded snapshot; null before one. */
  coreVersion: string | null;
  /** FB-96: the OS the core runs on; null before a snapshot or from an older core. */
  coreOs: CoreOs | null;
  /** FB-126: this computer's name; null from an older core. */
  deviceName: string | null;
  deviceNameCustom: boolean;
  /** Open attention requests, oldest first (snapshot `attention`, then `attention.*`). */
  attention: readonly AttentionSummary[];
  /** Tracked subagents of the roster sessions (snapshot `subagents`, then `subagent.updated`). */
  subagents: readonly SubagentSummary[];
  /**
   * The connected agent providers (snapshot `providers`, then `provider.updated`); null when the
   * snapshot had none (an older core: the web then runs in legacy mode, FB-49 P7).
   */
  providers: readonly ProviderInfo[] | null;
  /**
   * Requests seen leaving `open` since the app loaded (`attention.resolved`), by id, so a card
   * shown at that moment can say who answered. At most `RESOLVED_KEEP`, newest kept.
   */
  resolvedAttention: Readonly<Record<string, AttentionSummary>>;
  phase: RosterPhase;
  banner: Banner;
}

/** What the store needs from the event socket (`EventSocket` implements it). */
export interface RosterSocket {
  start(): void;
  stop(): void;
  onEvent(listener: (event: EventEnvelope) => void): () => void;
  onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void;
  getStatus(): SocketStatus;
  getAttempt(): number;
  subscribeStatus(listener: () => void): () => void;
}

export interface RosterDeps {
  socket: RosterSocket;
  loadSnapshot: () => Promise<Snapshot>;
  /** Delay before snapshot retry `n` (1-based) after a failed load. */
  retryMs?: (attempt: number) => number;
  /** Told when an event holds a value this library does not know. */
  onUnknown?: OnUnknown;
}

function defaultRetry(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** (attempt - 1));
}

/** What the connection banner should say for a roster phase and the socket beside it. */
export function bannerOf(phase: RosterPhase, status: SocketStatus, attempt: number): Banner {
  if (phase === "idle") return null;
  if (status === "reconnecting") return { kind: "reconnecting", attempt };
  if (phase === "resyncing") return { kind: "resyncing" };
  if (phase === "loading" || status === "connecting" || status === "idle") {
    return { kind: "connecting" };
  }
  if (status === "stale") return { kind: "stale" };
  return null;
}

const INITIAL: RosterState = {
  epoch: null,
  seq: 0,
  projects: [],
  sessions: [],
  health: DEFAULT_HEALTH,
  coreStartedAt: null,
  coreVersion: null,
  coreOs: null,
  deviceName: null,
  deviceNameCustom: false,
  attention: [],
  subagents: [],
  providers: null,
  resolvedAttention: {},
  phase: "idle",
  banner: null,
};

/** Resolved summaries kept for cards that are open when their request resolves. */
export const RESOLVED_KEEP = 100;

/** Open requests oldest first (the core's order; kept on every fold). */
function byOpenedAt(items: AttentionSummary[]): AttentionSummary[] {
  return items.sort(
    (a, b) =>
      Date.parse(a.openedAt) - Date.parse(b.openedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

function upsertAttention(
  items: readonly AttentionSummary[],
  summary: AttentionSummary,
): AttentionSummary[] {
  return byOpenedAt([...items.filter((a) => a.id !== summary.id), summary]);
}

function keepResolved(
  resolved: Readonly<Record<string, AttentionSummary>>,
  summary: AttentionSummary,
): Record<string, AttentionSummary> {
  const entries = Object.entries(resolved).filter(([id]) => id !== summary.id);
  entries.push([summary.id, summary]);
  return Object.fromEntries(entries.slice(-RESOLVED_KEEP));
}

function upsertSubagent(
  items: readonly SubagentSummary[],
  summary: SubagentSummary,
): SubagentSummary[] {
  const index = items.findIndex(
    (s) => s.sessionId === summary.sessionId && s.agentId === summary.agentId,
  );
  if (index < 0) return [...items, summary];
  const next = [...items];
  next[index] = summary;
  return next;
}

function upsert(projects: readonly Project[], project: Project): Project[] {
  const index = projects.findIndex((p) => p.projectId === project.projectId);
  if (index < 0) return [...projects, project];
  const next = [...projects];
  next[index] = project;
  return next;
}

function upsertSession(sessions: readonly Session[], session: Session): Session[] {
  const index = sessions.findIndex((s) => s.sessionId === session.sessionId);
  if (index < 0) return [...sessions, session];
  const next = [...sessions];
  next[index] = session;
  return next;
}

/**
 * The web client's one roster store (AD-31 client order): load the snapshot, then open the
 * socket with `resume {epoch, seq}`, then apply replayed and live events strictly in order.
 * Another epoch or an old seq is ignored, a gap or a `resync` reloads the snapshot while
 * buffering events, which apply afterwards when newer than the snapshot. It only folds what
 * the core sends; it holds no hub logic (INV-1).
 */
export class RosterStore {
  private state: RosterState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly deps: Required<RosterDeps>;
  /** Events held while a snapshot loads; null when none is loading. */
  private pending: EventEnvelope[] | null = null;
  private loadGeneration = 0;
  private loadAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private socketStarted = false;

  constructor(deps: RosterDeps) {
    this.deps = { retryMs: defaultRetry, onUnknown: () => {}, ...deps };
    deps.socket.onEvent((event) => this.onEvent(event));
    deps.socket.onControl((frame) => this.onControl(frame));
    deps.socket.subscribeStatus(() => this.refreshBanner());
  }

  getState = (): RosterState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Where the socket resumes from: the last applied event of the loaded snapshot's epoch. */
  position = (): ResumePosition | null =>
    this.state.epoch === null ? null : { epoch: this.state.epoch, seq: this.state.seq };

  start(): void {
    if (this.state.phase !== "idle") return;
    this.update({ phase: "loading" });
    void this.load();
  }

  stop(): void {
    this.loadGeneration += 1;
    this.pending = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.loadAttempt = 0;
    this.socketStarted = false;
    this.deps.socket.stop();
    this.state = INITIAL;
    this.emit();
  }

  private update(patch: Partial<RosterState>): void {
    const next = { ...this.state, ...patch };
    next.banner = bannerOf(next.phase, this.deps.socket.getStatus(), this.deps.socket.getAttempt());
    this.state = next;
    this.emit();
  }

  private refreshBanner(): void {
    const banner = bannerOf(
      this.state.phase,
      this.deps.socket.getStatus(),
      this.deps.socket.getAttempt(),
    );
    if (JSON.stringify(banner) === JSON.stringify(this.state.banner)) return;
    this.state = { ...this.state, banner };
    this.emit();
  }

  private emit(): void {
    callAll(this.listeners);
  }

  /** Loads (or reloads) the snapshot; events arriving meanwhile are held in `pending`. */
  private async load(): Promise<void> {
    const generation = ++this.loadGeneration;
    this.pending ??= [];
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    let snapshot: Snapshot;
    try {
      snapshot = await this.deps.loadSnapshot();
    } catch {
      if (generation !== this.loadGeneration) return;
      this.loadAttempt += 1;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (generation === this.loadGeneration) void this.load();
      }, this.deps.retryMs(this.loadAttempt));
      return;
    }
    if (generation !== this.loadGeneration) return;
    this.loadAttempt = 0;
    const held = this.pending ?? [];
    this.pending = null;
    this.update({
      epoch: snapshot.epoch,
      seq: snapshot.seq,
      projects: snapshot.projects,
      sessions: snapshot.sessions,
      health: snapshot.health,
      coreStartedAt: snapshot.core.startedAt,
      coreVersion: snapshot.core.version,
      coreOs: snapshot.core.os ?? null,
      deviceName: snapshot.core.deviceName ?? null,
      deviceNameCustom: snapshot.core.deviceNameCustom ?? false,
      attention: byOpenedAt([...snapshot.attention]),
      subagents: snapshot.subagents,
      providers: snapshot.providers ?? null,
      phase: "live",
    });
    for (const event of held) this.apply(event);
    if (!this.socketStarted) {
      this.socketStarted = true;
      this.deps.socket.start();
    }
  }

  private reload(): void {
    if (this.state.phase === "idle") return;
    if (this.state.phase === "live") this.update({ phase: "resyncing" });
    void this.load();
  }

  private onControl(frame: ReadyFrame | ResyncFrame): void {
    if (frame.op === "resync") this.reload();
  }

  private onEvent(event: EventEnvelope): void {
    if (this.state.phase === "idle") return;
    if (this.pending) {
      this.pending.push(event);
      return;
    }
    this.apply(event);
  }

  /** Keeps an event for after the snapshot that is loading. */
  private hold(event: EventEnvelope): void {
    this.pending?.push(event);
  }

  /** Applies the next event in order; ignores old ones and other epochs; reloads on a gap. */
  private apply(event: EventEnvelope): void {
    if (this.pending) {
      this.hold(event);
      return;
    }
    if (event.epoch !== this.state.epoch || event.seq <= this.state.seq) return;
    if (event.seq > this.state.seq + 1) {
      this.reload();
      this.hold(event);
      return;
    }
    this.update({ seq: event.seq, ...this.fold(event) });
  }

  private read<T>(schema: Schema<T>, event: EventEnvelope): T | null {
    return readEventData(schema, event.data, this.deps.onUnknown);
  }

  private fold(event: EventEnvelope): Partial<RosterState> {
    const { projects, sessions, attention, subagents, resolvedAttention } = this.state;
    switch (event.type) {
      case EventTypes.projectRegistered: {
        const data = this.read(ProjectRegisteredData, event);
        return data ? { projects: upsert(projects, data.project) } : {};
      }
      case EventTypes.projectUpdated: {
        const data = this.read(ProjectUpdatedData, event);
        return data ? { projects: upsert(projects, data.project) } : {};
      }
      case EventTypes.projectRemoved: {
        const data = this.read(ProjectRemovedData, event);
        if (!data) return {};
        const { projectId } = data;
        return {
          projects: projects.filter((p) => p.projectId !== projectId),
          sessions: sessions.filter((s) => s.projectId !== projectId),
          attention: attention.filter((a) => a.projectId !== projectId),
          subagents: subagents.filter((a) => a.projectId !== projectId),
        };
      }
      case EventTypes.sessionAdded: {
        const data = this.read(SessionAddedData, event);
        return data ? { sessions: upsertSession(sessions, data.session) } : {};
      }
      case EventTypes.sessionUpdated: {
        const data = this.read(SessionUpdatedData, event);
        return data ? { sessions: upsertSession(sessions, data.session) } : {};
      }
      case EventTypes.subagentUpdated: {
        const data = this.read(SubagentEventData, event);
        return data ? { subagents: upsertSubagent(subagents, data.subagent) } : {};
      }
      case EventTypes.providerUpdated: {
        const data = this.read(ProviderUpdatedData, event);
        if (!data) return {};
        const next = data.provider;
        const list = this.state.providers ?? [];
        return {
          providers: list.some((p) => p.id === next.id)
            ? list.map((p) => (p.id === next.id ? next : p))
            : [...list, next],
        };
      }
      case EventTypes.machinesChanged: {
        // FB-83: a removed computer sends no `provider.updated`, so its provider is dropped here.
        const data = this.read(MachineList, event);
        const list = this.state.providers;
        if (!data || list === null) return {};
        const ids = new Set(data.items.map((m) => m.id));
        const kept = list.filter((p) => p.machine === undefined || ids.has(p.id));
        return kept.length === list.length ? {} : { providers: kept };
      }
      case EventTypes.hubUpdated: {
        const data = this.read(HubUpdatedData, event);
        return data ? { ...data } : {};
      }
      case EventTypes.healthUpdated: {
        const data = this.read(HealthUpdatedData, event);
        return data ? { health: data.health } : {};
      }
      case EventTypes.attentionOpened: {
        const data = this.read(AttentionEventData, event);
        return data ? { attention: upsertAttention(attention, data.attention) } : {};
      }
      case EventTypes.attentionUpdated: {
        const data = this.read(AttentionEventData, event);
        if (!data || !attention.some((a) => a.id === data.attention.id)) return {};
        return { attention: upsertAttention(attention, data.attention) };
      }
      case EventTypes.attentionResolved: {
        const data = this.read(AttentionEventData, event);
        if (!data) return {};
        const summary = data.attention;
        return {
          attention: attention.filter((a) => a.id !== summary.id),
          resolvedAttention: keepResolved(resolvedAttention, summary),
        };
      }
      case EventTypes.sessionRemoved: {
        const data = this.read(SessionRemovedData, event);
        if (!data) return {};
        return {
          sessions: sessions.filter((s) => s.sessionId !== data.sessionId),
          subagents: subagents.filter((a) => a.sessionId !== data.sessionId),
        };
      }
      default:
        return {};
    }
  }
}
