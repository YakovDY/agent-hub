/**
 * The seam between the link and the provider protocol (FB-83 R3): the mirror of the other hub
 * becomes `projects.report` and `session.batch`.
 *
 * - Only a picture of a ready link is sent; the latest state of each session wins.
 * - One batch per 250 ms, at most 40 per 10 s, each at most 500 items and 200 KiB, so the core's
 *   flood and size limits are never reached.
 * - When the link is lost past its grace every session the core holds as live goes asleep; when
 *   it returns the true states and times are sent again. A session that disappeared ends.
 * - Times are already in this computer's clock (the mirror shifts them).
 */
import type { MachineLinkStatus, Project, Session } from "@agent-hub/contract";
import {
  EventSchemas,
  PROVIDER_V2_LIMITS,
  type ProviderContext,
  ReportedProject,
} from "@agent-hub/contract/provider/v2";
import { newCommandId } from "./call.ts";
import type { RemoteLink } from "./link.ts";

export const BATCH_INTERVAL_MS = 250;
export const BATCHES_PER_WINDOW = 40;
export const WINDOW_MS = 10_000;
/** Below the core's event limit (256 KiB). */
export const BATCH_BYTES = 200 * 1024;
export const REASON_READ_ONLY = "machine_read_only";
export const NOTICE_SKIPPED = "session_ids_skipped";

type Upsert = Record<string, unknown> & { sessionId: string };
type Item = { upsert: Upsert } | { ended: { sessionId: string; state: "asleep" } };

export interface ForwardHandle {
  /** `sessions.seed`: the sessions the core holds from before this worker started. */
  seed(sessionIds: readonly string[]): void;
  /** `sessions.resend`: send these again, whole. */
  resend(sessionIds: readonly string[]): void;
  /** `session.seen`: the user saw a turn end here. */
  seen(sessionId: string, turnEndAt: string): void;
  /**
   * Reports one project at once, so the core has it before the op that made it answers
   * (FB-104). False when the protocol cannot carry it.
   */
  adoptProject(project: Project): boolean;
  /** Whether the core was last told of this session as a live one. */
  delivered(sessionId: string): boolean;
  /**
   * Sessions the core has just been given as live ones (first, again after a sleep, or again on
   * request): only now does it take their requests and subagents.
   */
  onLive(listener: (sessionIds: string[]) => void): () => void;
  stop(): void;
}

export type Forwarder = (link: RemoteLink, ctx: ProviderContext) => ForwardHandle;

const OWN_ID = /^[A-Za-z0-9._-]{1,90}$/;

/**
 * The id this plugin reports: the other hub's, which may not hold a colon here, so a session of
 * another provider there (`codex:abc`) is `p.codex.abc`. Null: it cannot be written.
 */
export function ownSessionId(remoteId: string): string | null {
  const colon = remoteId.indexOf(":");
  const id = colon < 0 ? remoteId : `p.${remoteId.slice(0, colon)}.${remoteId.slice(colon + 1)}`;
  return OWN_ID.test(id) ? id : null;
}

/** The other hub's id of one of ours. */
export function remoteSessionId(ownId: string): string {
  const match = /^p\.([a-z][a-z0-9-]{0,31})\.(.+)$/.exec(ownId);
  return match ? `${match[1]}:${match[2]}` : ownId;
}

function upsertOf(sessionId: string, session: Session): Upsert {
  return {
    sessionId,
    projectRemoteId: session.projectId,
    relativeCwd: session.relativeCwd,
    cwd: session.cwd,
    state: session.state,
    live: session.live,
    waitingFor: session.waitingFor,
    activity: { kind: session.activity.kind, tool: session.activity.tool },
    title: session.title,
    origin: session.origin,
    holder: session.holder,
    endReason: session.endReason,
    startedAt: session.startedAt,
    stateSince: session.stateSince,
    activitySince: session.activity.since,
    lastActivityAt: session.lastActivityAt,
    lastTurnEndAt: session.lastTurnEndAt ?? null,
    // At first sight only: a turn already seen there is no news here.
    ...(session.lastTurnEndAt && session.unseenTurnEndAt === null
      ? { seenTurnEndAt: session.lastTurnEndAt }
      : {}),
    alert: session.alert,
    alertAt: session.alertAt,
    warning: session.warning,
    backgroundState: session.backgroundState,
    // The other computer's process ids mean nothing here.
    pid: null,
    backgroundId: null,
    model: session.model ?? null,
    effort: session.effort ?? null,
    ...(session.effortSource ? { effortSource: session.effortSource } : {}),
    ...(session.context === undefined ? {} : { context: session.context }),
    toolErrorAt: session.toolErrorAt ?? null,
    backgroundTasks: session.backgroundTasks ?? [],
    // Nothing is controlled through the link yet (R5).
    steer: {
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      reason: REASON_READ_ONLY,
    },
    prompted: true,
  };
}

function asleepOf(upsert: Upsert, since: string): Upsert {
  return {
    ...upsert,
    state: "asleep",
    live: false,
    waitingFor: null,
    activity: { kind: "sleeping", tool: null },
    stateSince: since,
    activitySince: since,
    backgroundTasks: [],
    toolErrorAt: null,
  };
}

interface Report {
  projects: ReportedProject[];
  complete: boolean;
}

function reportOf(projects: Iterable<Project>, whole: boolean): Report {
  const out: ReportedProject[] = [];
  let bytes = 0;
  // A complete report deletes what it leaves out, with the user's settings and the sessions.
  let complete = whole;
  for (const project of projects) {
    // Depth one: a project the other hub itself got from a third one is not passed on.
    if (project.provider !== undefined) continue;
    const parsed = ReportedProject.safeParse({
      remoteId: project.projectId,
      root: project.rootPath,
      name: project.name.slice(0, 64) || "?",
      color: project.color,
      shape: project.shape,
      ignoredFolders: project.ignoredFolders.filter((folder) => folder.length <= 256).slice(0, 32),
      active: project.active,
    });
    // Only an id or a root that the protocol cannot carry, and those never change: the core never
    // had this project, so leaving it out deletes nothing.
    if (!parsed.success) continue;
    bytes += Buffer.byteLength(JSON.stringify(parsed.data)) + 1;
    if (out.length >= PROVIDER_V2_LIMITS.batchItems || bytes > BATCH_BYTES) {
      complete = false;
      break;
    }
    out.push(parsed.data);
  }
  return { projects: out, complete };
}

interface Held {
  upsert: Upsert;
  json: string;
  /** The mirror's object it was made from: the same one again is no change. */
  source: Session | null;
}

export interface ForwardOptions {
  now?: () => number;
}

export function createForwarder(options: ForwardOptions = {}): Forwarder {
  const now = options.now ?? Date.now;
  return (link, ctx) => {
    /** What the core holds, by our id, as last queued. */
    const held = new Map<string, Held>();
    /** Waiting to be sent, one per session, oldest first. */
    const pending = new Map<string, Item>();
    /** Sessions of an earlier run of this worker, until the first picture says what became of them. */
    const seeded = new Set<string>();
    /** Sessions the user removed on the other hub. */
    const removedThere = new Set<string>();
    /** Sessions the core was last told of as live. */
    const liveThere = new Set<string>();
    const liveListeners = new Set<(sessionIds: string[]) => void>();
    let reported = new Set<string>();
    let lastReport = "";
    let skipped = 0;
    let offline = false;
    /** The first picture and the one after a loss: not sampled for freshness. */
    let catchUp = true;
    let sentAt: number[] = [];
    let lookedAt = Number.NEGATIVE_INFINITY;
    let sendTimer: NodeJS.Timeout | null = null;
    let lookTimer: NodeJS.Timeout | null = null;

    const drain = (): void => {
      if (sendTimer) return;
      if (pending.size === 0) {
        catchUp = false;
        return;
      }
      const at = now();
      // `abs`: a clock that was set back must not hold the batches until it catches up.
      sentAt = sentAt.filter((time) => Math.abs(at - time) < WINDOW_MS);
      const last = sentAt.at(-1);
      const oldest = sentAt[0];
      const wait = Math.max(
        last === undefined ? 0 : last + BATCH_INTERVAL_MS - at,
        sentAt.length >= BATCHES_PER_WINDOW && oldest !== undefined ? oldest + WINDOW_MS - at : 0,
      );
      if (wait > 0) {
        sendTimer = setTimeout(() => {
          sendTimer = null;
          drain();
        }, wait);
        sendTimer.unref();
        return;
      }
      const items: Item[] = [];
      let bytes = 0;
      for (const [id, item] of pending) {
        const size = Buffer.byteLength(JSON.stringify(item)) + 1;
        if (
          items.length >= PROVIDER_V2_LIMITS.batchItems ||
          (items.length > 0 && bytes + size > BATCH_BYTES)
        ) {
          break;
        }
        bytes += size;
        items.push(item);
        pending.delete(id);
      }
      sentAt.push(at);
      const fresh: string[] = [];
      ctx.emit("session.batch", {
        origin: {
          source: "link",
          at: new Date(at).toISOString(),
          ...(catchUp ? { sampled: false } : {}),
        },
        items,
      });
      for (const item of items) {
        const upsert = "upsert" in item ? item.upsert : null;
        const id = upsert
          ? upsert.sessionId
          : (item as Exclude<Item, { upsert: Upsert }>).ended.sessionId;
        if (upsert?.live === true && upsert.removedByUser !== true) {
          if (!liveThere.has(id)) fresh.push(id);
          liveThere.add(id);
        } else liveThere.delete(id);
      }
      if (fresh.length > 0) for (const listener of liveListeners) listener(fresh);
      drain();
    };

    const queue = (id: string, item: Item): void => {
      pending.delete(id);
      pending.set(id, item);
    };

    /** Compares the mirror with what the core holds and sends the difference. */
    const look = (): void => {
      if (lookTimer) clearTimeout(lookTimer);
      lookTimer = null;
      const state = link.state;
      // Never from a stale mirror: only a ready link says what is there.
      if (link.status.link !== "online" || state === null) return;
      lookedAt = now();

      const report = reportOf(state.projects.values(), state.projectsWhole);
      const json = JSON.stringify(report);
      if (json !== lastReport) {
        const ids = new Set(report.projects.map((project) => project.remoteId));
        // The sessions of a project the core did not know are sent again, after it.
        for (const [id, one] of held) {
          const project = one.upsert.projectRemoteId as string;
          if (ids.has(project) && !reported.has(project)) {
            held.delete(id);
            liveThere.delete(id);
          }
        }
        reported = ids;
        lastReport = json;
        ctx.emit("projects.report", report);
      }

      const seen = new Set<string>();
      let unwritable = 0;
      for (const session of state.sessions.values()) {
        if (!reported.has(session.projectId)) continue;
        const id = ownSessionId(session.sessionId);
        const before = id === null ? undefined : held.get(id);
        if (id !== null && before?.source === session) {
          seen.add(id);
          continue;
        }
        const upsert = id === null ? null : upsertOf(id, session);
        const next = JSON.stringify(upsert);
        if (
          id === null ||
          Buffer.byteLength(next) > BATCH_BYTES ||
          !EventSchemas["session.upsert"].safeParse(upsert).success
        ) {
          unwritable += 1;
          continue;
        }
        seen.add(id);
        seeded.delete(id);
        held.set(id, { upsert: upsert as Upsert, json: next, source: session });
        if (before?.json === next) continue;
        // Restored there: the removal that came from there is undone here.
        const restored = removedThere.delete(id);
        queue(id, { upsert: { ...(upsert as Upsert), ...(restored ? { removed: false } : {}) } });
      }
      for (const [id, one] of held) {
        if (seen.has(id)) continue;
        held.delete(id);
        if (removedThere.has(id)) {
          // Only a resting session is removed there. Its last state may have come together with
          // the removal, so a busy one is not repeated: the core would keep it, working for ever.
          const { state: last } = one.upsert;
          const busy = last === "working" || last === "waiting";
          const upsert = busy ? asleepOf(one.upsert, new Date(now()).toISOString()) : one.upsert;
          queue(id, { upsert: { ...upsert, removedByUser: true } });
        } else if (one.upsert.live === true)
          queue(id, { ended: { sessionId: id, state: "asleep" } });
      }
      for (const id of seeded) queue(id, { ended: { sessionId: id, state: "asleep" } });
      seeded.clear();

      if (unwritable !== skipped) {
        skipped = unwritable;
        ctx.emit("notice", {
          code: NOTICE_SKIPPED,
          tone: "warn",
          args: { count: String(skipped) },
          active: skipped > 0,
        });
      }
      drain();
    };

    const soon = (): void => {
      if (lookTimer) return;
      // Also when nothing but projects changes: a report is an event against the flood limit too.
      const last = Math.max(lookedAt, sentAt.at(-1) ?? Number.NEGATIVE_INFINITY);
      const wait = last + BATCH_INTERVAL_MS - now();
      lookTimer = setTimeout(look, Math.min(BATCH_INTERVAL_MS, Math.max(0, wait)));
      lookTimer.unref();
    };

    /** The link is lost: nothing is live there that this hub can see. */
    const sleep = (status: MachineLinkStatus): void => {
      offline = true;
      // What still waits stays queued; a live session's entry is replaced by its sleeping one.
      for (const [id, one] of held) {
        if (one.upsert.live !== true) continue;
        const upsert = asleepOf(one.upsert, status.since);
        held.set(id, { upsert, json: JSON.stringify(upsert), source: null });
        queue(id, { upsert });
      }
      drain();
    };

    const stopStatus = link.onStatus((status) => {
      if (status.link === "online") {
        if (offline) {
          offline = false;
          catchUp = true;
        }
        // Before the link is told: the core has the true states when it hears `online`.
        look();
      } else if (status.link !== "connecting" && !offline) {
        sleep(status);
      }
    });
    const stopChanges = link.onChange((change) => {
      if (change.kind === "snapshot") {
        catchUp = true;
      } else if (change.type === "session.removed") {
        const data = change.data as { sessionId: string; reason: string };
        const id = data.reason === "user" ? ownSessionId(data.sessionId) : null;
        if (id !== null && held.has(id)) removedThere.add(id);
      }
      soon();
    });

    return {
      seed(sessionIds) {
        for (const id of sessionIds) if (!held.has(id)) seeded.add(id);
      },
      resend(sessionIds) {
        for (const id of sessionIds) {
          held.delete(id);
          liveThere.delete(id);
          // Gone there by now: it is ended like one of an earlier run.
          seeded.add(id);
        }
        soon();
      },
      seen(sessionId, turnEndAt) {
        if (link.status.link !== "online") return;
        // Seen there already: nothing to say.
        if (link.state?.sessions.get(remoteSessionId(sessionId))?.unseenTurnEndAt === null) return;
        void link
          .request("/api/v1/commands/sessions.markSeen", {
            method: "POST",
            interactive: false,
            body: {
              commandId: newCommandId(),
              sessionId: remoteSessionId(sessionId),
              // Back into the other computer's clock.
              turnEndAt: new Date(Date.parse(turnEndAt) + link.clockOffsetMs).toISOString(),
            },
          })
          .catch(() => {});
      },
      adoptProject(project) {
        link.adoptProject(project);
        // Not complete: it says nothing about the others.
        const report = reportOf([project], false);
        if (report.projects.length === 0) return false;
        ctx.emit("projects.report", report);
        return true;
      },
      delivered: (sessionId) => liveThere.has(sessionId),
      onLive(listener) {
        liveListeners.add(listener);
        return () => liveListeners.delete(listener);
      },
      stop() {
        stopStatus();
        stopChanges();
        if (sendTimer) clearTimeout(sendTimer);
        if (lookTimer) clearTimeout(lookTimer);
        sendTimer = lookTimer = null;
      },
    };
  };
}
