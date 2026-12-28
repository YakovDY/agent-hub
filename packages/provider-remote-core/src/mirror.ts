/**
 * A plain copy of another hub's state: its snapshot plus the events applied since. Times are in
 * this computer's clock. Sessions, attention and subagents of a hub that the other one itself
 * connects to are left out (depth one, AD-125: the second safeguard).
 */
import {
  AttentionEventData,
  type AttentionSummary,
  type EventType,
  EventTypes,
  Health,
  HealthUpdatedData,
  HubUpdatedData,
  Project,
  ProjectRegisteredData,
  ProjectRemovedData,
  ProjectUpdatedData,
  ProviderInfo,
  ProviderUpdatedData,
  ProviderUsageData,
  Session,
  SessionAddedData,
  SessionCommandsChangedEventData,
  SessionRemovedData,
  SessionUpdatedData,
  Snapshot,
  SubagentEventData,
  SubagentSummary,
  AttentionSummary as SummarySchema,
  type UsageSnapshot,
} from "@agent-hub/contract";
import { type Schema, shiftTimes, tolerantParse } from "./parse.ts";

export interface RemoteState {
  epoch: string;
  /** The last event applied. Holes are normal: the other hub filters. */
  seq: number;
  core: Snapshot["core"];
  health: Health;
  projects: Map<string, Project>;
  /**
   * `projects` holds every project the other hub named. False when one could not be read or kept:
   * a project missing from the map is then no proof that it was deleted there.
   */
  projectsWhole: boolean;
  sessions: Map<string, Session>;
  /** Open requests by id. */
  attention: Map<string, AttentionSummary>;
  subagents: Map<string, SubagentSummary>;
  providers: Map<string, ProviderInfo>;
  usage: Map<string, UsageSnapshot | null>;
}

export type MirrorChange =
  | { kind: "snapshot" }
  /** `data` is the parsed data of the event; its changes are already in the state. */
  | { kind: "event"; type: EventType; data: unknown };

export function subagentKey(sessionId: string, agentId: string): string {
  return `${sessionId}\n${agentId}`;
}

/** At most this many of each kind are kept: another hub must not fill this computer's memory. */
export const MAX_ITEMS = 5000;

/** Sets an entry; a new one over the limit is refused. */
function keep<T>(map: Map<string, T>, key: string, value: T): boolean {
  if (map.size >= MAX_ITEMS && !map.has(key)) return false;
  map.set(key, value);
  return true;
}

/** The parts of a snapshot that are not lists; a list is read item by item. */
const Head = Snapshot.pick({ epoch: true, seq: true, generatedAt: true });
const Core = Snapshot.shape.core;

function list<T>(value: unknown, schema: Schema<T>, offsetMs: number): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const item of value.slice(0, MAX_ITEMS)) {
    const parsed = tolerantParse(schema, item);
    if (parsed !== null) out.push(shiftTimes(parsed, offsetMs));
  }
  return out;
}

export class Mirror {
  state: RemoteState | null = null;
  private offsetMs = 0;
  /** Providers of the other hub that are hubs themselves, and their sessions. */
  private foreignProviders = new Set<string>();
  private foreignSessions = new Set<string>();

  /** The other core's id as the snapshot gives it, before it is applied; null when unreadable. */
  static coreIdOf(raw: unknown): string | null {
    const core = tolerantParse(Core, (raw as { core?: unknown } | null)?.core);
    return core?.coreId ?? null;
  }

  /** False when the answer is not a snapshot; the state is then left as it was. */
  load(raw: unknown, offsetMs: number): boolean {
    const head = Head.safeParse(raw);
    if (!head.success) return false;
    const body = raw as Record<string, unknown>;
    const core = tolerantParse(Core, body.core);
    const health = tolerantParse(Health, body.health);
    if (core === null || health === null) return false;
    this.offsetMs = offsetMs;
    const providers = list(body.providers, ProviderInfo, offsetMs);
    this.foreignProviders = new Set(providers.filter((p) => p.machine).map((p) => p.id));
    this.foreignSessions = new Set();
    const projects = list(body.projects, Project, offsetMs);
    const state: RemoteState = {
      epoch: head.data.epoch,
      seq: head.data.seq,
      core: shiftTimes(core, offsetMs),
      health: shiftTimes(health, offsetMs),
      projects: new Map(projects.map((item) => [item.projectId, item])),
      projectsWhole: Array.isArray(body.projects) && projects.length === body.projects.length,
      sessions: new Map(),
      attention: new Map(),
      subagents: new Map(),
      providers: new Map(providers.filter((p) => !p.machine).map((p) => [p.id, p])),
      usage: new Map(),
    };
    for (const session of list(body.sessions, Session, offsetMs)) {
      if (this.isForeign(session)) this.foreignSessions.add(session.sessionId);
      else state.sessions.set(session.sessionId, session);
    }
    for (const item of list(body.attention, SummarySchema, offsetMs)) {
      if (!this.foreignSessions.has(item.sessionId)) state.attention.set(item.id, item);
    }
    for (const item of list(body.subagents, SubagentSummary, offsetMs)) {
      if (this.foreignSessions.has(item.sessionId)) continue;
      state.subagents.set(subagentKey(item.sessionId, item.agentId), item);
    }
    this.state = state;
    return true;
  }

  /** Keeps `session` unless the state holds a later one; returns what it holds then. */
  adoptSession(session: Session): Session | null {
    const state = this.state;
    if (state === null || this.isForeign(session)) return null;
    const held = state.sessions.get(session.sessionId);
    if (
      held !== undefined &&
      (Date.parse(held.stateSince) > Date.parse(session.stateSince) ||
        Date.parse(held.lastActivityAt ?? "") > Date.parse(session.lastActivityAt ?? ""))
    ) {
      return held;
    }
    return keep(state.sessions, session.sessionId, session) ? session : null;
  }

  private isForeign(session: Session): boolean {
    return this.foreignProviders.has(session.provider ?? "claude");
  }

  private data<T>(schema: Schema<T>, raw: unknown): T | null {
    const parsed = tolerantParse(schema, raw);
    return parsed === null ? null : shiftTimes(parsed, this.offsetMs);
  }

  /** Applies one event; null when it changes nothing the mirror keeps or cannot be read. */
  apply(type: string, raw: unknown): MirrorChange | null {
    const state = this.state;
    if (state === null) return null;
    const change = (data: unknown): MirrorChange => ({
      kind: "event",
      type: type as EventType,
      data,
    });
    switch (type) {
      case EventTypes.hubUpdated: {
        const data = this.data(HubUpdatedData, raw);
        if (data === null) return null;
        state.core = { ...state.core, ...data };
        return change(data);
      }
      case EventTypes.sessionAdded:
      case EventTypes.sessionUpdated: {
        const data = this.data(
          type === EventTypes.sessionAdded ? SessionAddedData : SessionUpdatedData,
          raw,
        );
        if (data === null) return null;
        if (this.isForeign(data.session)) {
          if (this.foreignSessions.size < MAX_ITEMS) {
            this.foreignSessions.add(data.session.sessionId);
          }
          return null;
        }
        return keep(state.sessions, data.session.sessionId, data.session) ? change(data) : null;
      }
      case EventTypes.sessionRemoved: {
        const data = this.data(SessionRemovedData, raw);
        if (data === null || this.foreignSessions.delete(data.sessionId)) return null;
        state.sessions.delete(data.sessionId);
        for (const [id, item] of state.attention) {
          if (item.sessionId === data.sessionId) state.attention.delete(id);
        }
        for (const [key, item] of state.subagents) {
          if (item.sessionId === data.sessionId) state.subagents.delete(key);
        }
        return change(data);
      }
      case EventTypes.projectRegistered:
      case EventTypes.projectUpdated: {
        const data = this.data(
          type === EventTypes.projectRegistered ? ProjectRegisteredData : ProjectUpdatedData,
          raw,
        );
        if (data !== null && keep(state.projects, data.project.projectId, data.project)) {
          return change(data);
        }
        state.projectsWhole = false;
        return null;
      }
      case EventTypes.projectRemoved: {
        const data = this.data(ProjectRemovedData, raw);
        if (data === null) return null;
        state.projects.delete(data.projectId);
        return change(data);
      }
      case EventTypes.healthUpdated: {
        const data = this.data(HealthUpdatedData, raw);
        if (data === null) return null;
        state.health = data.health;
        return change(data);
      }
      case EventTypes.attentionOpened:
      case EventTypes.attentionUpdated:
      case EventTypes.attentionResolved: {
        const data = this.data(AttentionEventData, raw);
        if (data === null || this.foreignSessions.has(data.attention.sessionId)) return null;
        if (type === EventTypes.attentionResolved) state.attention.delete(data.attention.id);
        else if (!keep(state.attention, data.attention.id, data.attention)) return null;
        return change(data);
      }
      case EventTypes.subagentUpdated: {
        const data = this.data(SubagentEventData, raw);
        if (data === null || this.foreignSessions.has(data.subagent.sessionId)) return null;
        const key = subagentKey(data.subagent.sessionId, data.subagent.agentId);
        return keep(state.subagents, key, data.subagent) ? change(data) : null;
      }
      case EventTypes.providerUpdated: {
        const data = this.data(ProviderUpdatedData, raw);
        if (data === null) return null;
        const { provider } = data;
        if (provider.machine) {
          if (this.foreignProviders.size < MAX_ITEMS) this.foreignProviders.add(provider.id);
          state.providers.delete(provider.id);
          return null;
        }
        this.foreignProviders.delete(provider.id);
        return keep(state.providers, provider.id, provider) ? change(data) : null;
      }
      case EventTypes.providerUsage: {
        const data = this.data(ProviderUsageData, raw);
        if (data === null || this.foreignProviders.has(data.provider)) return null;
        return keep(state.usage, data.provider, data.usage) ? change(data) : null;
      }
      case EventTypes.sessionCommandsChanged: {
        const data = this.data(SessionCommandsChangedEventData, raw);
        if (data === null || this.foreignSessions.has(data.sessionId)) return null;
        return change(data);
      }
      default:
        return null;
    }
  }
}
