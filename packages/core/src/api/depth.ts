/**
 * Depth one (FB-83, AD-125): a `core` device sees and controls only what this hub's own agents
 * do, never what came from another machine. So the Mac may show the PC and the PC the Mac, and
 * nothing circulates. Filtering never renumbers events: the other side expects the holes.
 */
import {
  type AttentionSummary,
  type EventEnvelope,
  EventTypes,
  type Snapshot,
} from "@agent-hub/contract";
import { EVENT_ACCESS } from "./access.ts";

/** What belongs to another machine. */
export interface Foreign {
  provider(providerId: string): boolean;
  session(sessionId: string): boolean;
  project(projectId: string): boolean;
}

export const NOTHING_FOREIGN: Foreign = {
  provider: () => false,
  session: () => false,
  project: () => false,
};

export interface ForeignSources {
  /** The providers of the runtime; a plugin of another machine carries `machine`. */
  providers: () => ReadonlyArray<{ id: string; machine?: unknown }>;
  /** A session's provider: the roster's, else the one its id's prefix names; null unknown. */
  providerOfSession: (sessionId: string) => string | null;
  project?: (projectId: string) => boolean;
  /** Whether what is stored gives the session to a machine, whatever its link does. */
  ownedSession?: (sessionId: string) => boolean;
  /**
   * Ids of every machine started since the core began, filled as each one starts: a machine
   * that came and went while no `core` device was connected still has events to replay.
   */
  machineIds?: ReadonlySet<string>;
}

export function foreignFrom(sources: ForeignSources): Foreign {
  // Only grows: what a removed machine leaves behind (its last events) stays foreign.
  const seen = new Set<string>();
  const provider = (id: string): boolean => {
    if (seen.has(id) || sources.machineIds?.has(id)) return true;
    for (const info of sources.providers()) if (info.machine !== undefined) seen.add(info.id);
    return seen.has(id);
  };
  return {
    provider,
    session(sessionId) {
      if (sources.ownedSession?.(sessionId)) return true;
      const own = sources.providerOfSession(sessionId);
      if (own !== null) return provider(own);
      const prefix = sessionId.indexOf(":");
      return prefix > 0 && provider(sessionId.slice(0, prefix));
    },
    project: sources.project ?? (() => false),
  };
}

/** A record of the wire that may name its session, project and provider. */
interface Owned {
  sessionId?: unknown;
  projectId?: unknown;
  provider?: unknown;
  id?: unknown;
}

/** Whether a record names a session, project or provider of another machine. */
export function foreignRecord(foreign: Foreign, record: unknown): boolean {
  if (typeof record !== "object" || record === null) return false;
  const { sessionId, projectId, provider } = record as Owned;
  return (
    (typeof sessionId === "string" && foreign.session(sessionId)) ||
    (typeof projectId === "string" && foreign.project(projectId)) ||
    (typeof provider === "string" && foreign.provider(provider))
  );
}

/**
 * A request as another hub gets it: which of this hub's own devices answered is not named
 * (another hub may not read the device list either).
 */
export function requestForCore(summary: AttentionSummary): AttentionSummary {
  return summary.deviceName ? { ...summary, deviceName: null } : summary;
}

/** An event `eventForCore` lets through, as another hub gets it. */
export function eventAsCore(event: EventEnvelope): EventEnvelope {
  const { attention } = event.data;
  if (typeof attention !== "object" || attention === null) return event;
  return {
    ...event,
    data: { ...event.data, attention: requestForCore(attention as AttentionSummary) },
  };
}

/** Whether a `core` device's socket carries this event (live or replayed). */
export function eventForCore(foreign: Foreign, event: EventEnvelope): boolean {
  const type = event.type as keyof typeof EVENT_ACCESS;
  if (!Object.hasOwn(EVENT_ACCESS, type) || EVENT_ACCESS[type] !== "core") return false;
  const data = event.data;
  if (type === EventTypes.providerUpdated) {
    const info = data.provider as { id?: unknown } | undefined;
    return typeof info?.id !== "string" || !foreign.provider(info.id);
  }
  return ![data, data.session, data.project, data.attention, data.subagent].some((record) =>
    foreignRecord(foreign, record),
  );
}

/** The snapshot as a `core` device gets it. */
export function snapshotForCore(foreign: Foreign, snapshot: Snapshot): Snapshot {
  const own = (record: unknown): boolean => !foreignRecord(foreign, record);
  return {
    ...snapshot,
    projects: snapshot.projects.filter(own),
    sessions: snapshot.sessions.filter(own),
    attention: snapshot.attention.filter(own).map(requestForCore),
    subagents: snapshot.subagents.filter(own),
    ...(snapshot.providers
      ? { providers: snapshot.providers.filter((info) => !foreign.provider(info.id)) }
      : {}),
  };
}
