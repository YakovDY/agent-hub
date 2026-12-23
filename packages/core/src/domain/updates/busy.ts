/**
 * FB-108: is anybody or anything using this computer's hub now? An update installs itself only
 * while this says nothing. Not use: an open page, its socket and the reads it makes by itself;
 * a session that waits for the next prompt or sleeps; what belongs to another computer.
 */
import type { Session } from "@agent-hub/contract";
import { AUTO_GAP_MS } from "./service.ts";

export type BusyReason = "approval" | "launch" | "work" | "message" | "upload" | "activity";

/**
 * How long a person's action, or a turn's end, still counts. As long as the longest pause between
 * two looks, so no look misses one; the service's quiet time comes on top.
 */
export const RECENT_MS = AUTO_GAP_MS;

/** Commands the page sends by itself (a turn ended in front of it; alerts set up again). */
const AUTOMATIC_COMMANDS: ReadonlySet<string> = new Set(["sessions.markSeen", "push.subscribe"]);

const CONVERSATION_READS: ReadonlySet<string> = new Set([
  "/api/v1/sessions/:sessionId/conversation",
  "/api/v1/sessions/:sessionId/conversation/outline",
  "/api/v1/sessions/:sessionId/subagents/:agentId/conversation",
]);

export interface ApiRequestSeen {
  method: string;
  /** The route's pattern, e.g. `/api/v1/commands/sessions.launch`. */
  route: string;
  /** The device's role; null on a route without a token. */
  role: string | null;
  query: Record<string, unknown>;
}

/** What the API is doing for somebody: fed by the server, read by `busyReason`. */
export class HubUse {
  private readonly now: () => number;
  private commands = 0;
  private uploads = 0;
  private personAt: number | null = null;

  constructor(now: () => number) {
    this.now = now;
  }

  /** A command is being run; call the returned function when it has ended. */
  command(): () => void {
    this.commands += 1;
    return () => {
      this.commands -= 1;
    };
  }

  /**
   * An authenticated request, before its handler. `onClose` registers what runs once the
   * connection of this request is over (answered or broken).
   */
  request(seen: ApiRequestSeen, onClose: (done: () => void) => void): void {
    const upload = seen.method === "POST" && seen.route === "/api/v1/uploads";
    if (upload) {
      this.uploads += 1;
      onClose(() => {
        this.uploads -= 1;
      });
    }
    if (seen.role !== "person") return;
    const command =
      seen.method === "POST" && seen.route.startsWith("/api/v1/commands/")
        ? seen.route.slice("/api/v1/commands/".length)
        : null;
    // One item is the page re-reading a session's status (`refreshStatus`), not a person.
    const read =
      seen.method === "GET" && CONVERSATION_READS.has(seen.route) && seen.query.limit !== "1";
    if (upload || read || (command !== null && !AUTOMATIC_COMMANDS.has(command))) {
      this.personAt = this.now();
    }
  }

  get commandRunning(): boolean {
    return this.commands > 0;
  }

  get uploading(): boolean {
    return this.uploads > 0;
  }

  get personRecently(): boolean {
    return this.personAt !== null && this.now() - this.personAt <= RECENT_MS;
  }
}

export interface BusyPorts {
  /** The session ids of the open attention requests. */
  openRequests(): readonly { sessionId: string }[];
  /** A launch or a continue is in progress. */
  launching(): boolean;
  /** Every session that may be at work (`Roster.possiblyAtWork`). */
  sessions(): readonly Pick<
    Session,
    "sessionId" | "state" | "live" | "subagentCounts" | "lastTurnEndAt"
  >[];
  /** Whether the session runs on this computer, not on a linked one. */
  own(sessionId: string): boolean;
  use: HubUse;
  now(): number;
}

/** Why the hub is in use; null when it is free. */
export function busyReason(ports: BusyPorts): BusyReason | null {
  if (ports.openRequests().some((request) => ports.own(request.sessionId))) return "approval";
  if (ports.launching()) return "launch";
  const now = ports.now();
  const atWork = ports.sessions().some((session) => {
    if (!ports.own(session.sessionId)) return false;
    if (session.state === "working" || session.state === "waiting") return true;
    if (session.live && session.subagentCounts.running > 0) return true;
    // A turn that started and ended between two looks.
    const ended = session.lastTurnEndAt ? Date.parse(session.lastTurnEndAt) : Number.NaN;
    return now - ended <= RECENT_MS;
  });
  if (atWork) return "work";
  if (ports.use.commandRunning) return "message";
  if (ports.use.uploading) return "upload";
  return ports.use.personRecently ? "activity" : null;
}
