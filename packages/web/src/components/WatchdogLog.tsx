import {
  type EventEnvelope,
  EventTypes,
  type WatchdogLogEntry,
  WatchdogLoggedEventData,
  type WatchdogLogPage,
} from "@agent-hub/contract";
import { useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";

/** How each log kind reads in the tab (AD-67). Unknown kinds show as the code. */
const KIND_TEXT: Record<string, string> = {
  tracked: "tracked",
  silence_start: "went quiet",
  ask_sent: "status ask sent",
  ask_skipped: "status ask skipped",
  flagged: "flagged stuck",
  cleared: "recovered",
  reset: "reset",
  long_running: "long-running",
  finished: "finished",
  reopened: "reopened",
  false_alarm: "marked not stuck",
  false_alarm_undone: "not-stuck mark undone",
  ambiguous_cpu: "CPU credit unclear",
};

export function kindText(kind: string): string {
  return KIND_TEXT[kind] ?? kind;
}

/** `HH:MM:SS` in the browser's local time. */
function clock(time: string): string {
  return new Date(time).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "session_not_found") {
      return "The hub does not know this session (session_not_found).";
    }
    return `The core refused this (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

/**
 * Merges log rows into the list, newest first and without duplicates (a live row can also be in
 * the first page). Rows with equal times keep their given order (current ones first).
 */
export function mergeLog(
  current: readonly WatchdogLogEntry[],
  rows: readonly WatchdogLogEntry[],
): WatchdogLogEntry[] {
  const ids = new Set(current.map((entry) => entry.id));
  const added = rows.filter((entry) => !ids.has(entry.id));
  if (added.length === 0) return [...current];
  return [...current, ...added].sort((a, b) => b.at.localeCompare(a.at));
}

/** The slice of the event socket the log needs (`EventSocket.onEvent`). */
export interface LogSocket {
  onEvent(listener: (event: EventEnvelope) => void): () => void;
}

/**
 * The "Watchdog" tab of the conversation view (E04 AD-67): the session's log newest first, an
 * "Older" button that pages by `nextBefore`, and new rows prepended from `watchdog.logged` while
 * it is open. It shows what the core logged and decides nothing (INV-1).
 */
export function WatchdogLog({
  sessionId,
  loadPage,
  socket,
  agentTypes,
}: {
  sessionId: string;
  loadPage: (before: string | null) => Promise<WatchdogLogPage>;
  socket?: LogSocket;
  /** `agentId → agent type` of the roster's subagents (text only); the id shows otherwise. */
  agentTypes?: ReadonlyMap<string, string>;
}) {
  const [items, setItems] = useState<WatchdogLogEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const load = useRef(loadPage);
  load.current = loadPage;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads when the session changes
  useEffect(() => {
    let alive = true;
    setItems([]);
    setPhase("loading");
    setError(null);
    load
      .current(null)
      .then((page) => {
        if (!alive) return;
        setItems((current) => mergeLog(page.items, current));
        setNextBefore(page.nextBefore);
        setPhase("ready");
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setError(failureText(failure));
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!socket) return;
    return socket.onEvent((event) => {
      if (event.type !== EventTypes.watchdogLogged) return;
      const parsed = WatchdogLoggedEventData.safeParse(event.data);
      if (!parsed.success || parsed.data.entry.sessionId !== sessionId) return;
      const entry = parsed.data.entry;
      setItems((current) => mergeLog(current, [entry]));
    });
  }, [socket, sessionId]);

  async function older() {
    if (nextBefore === null || loadingOlder) return;
    setLoadingOlder(true);
    setError(null);
    try {
      const page = await load.current(nextBefore);
      setItems((current) => mergeLog(current, page.items));
      setNextBefore(page.nextBefore);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setLoadingOlder(false);
    }
  }

  return (
    <section className="watchdog-log" aria-label="Watchdog log">
      {phase === "loading" && <p className="muted">Loading…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {phase === "ready" && items.length === 0 && (
        <p className="muted">The watchdog has logged nothing for this session yet.</p>
      )}
      {items.length > 0 && (
        <ol className="watchdog-rows">
          {items.map((entry) => {
            const who = agentTypes?.get(entry.agentId) ?? entry.agentId.slice(0, 8);
            const tool = entry.detail.tool;
            return (
              <li key={entry.id} className="watchdog-row" data-kind={entry.kind}>
                <time dateTime={entry.at} className="item-time">
                  {clock(entry.at)}
                </time>{" "}
                <span className="watchdog-agent">{who}</span>{" "}
                <span className="watchdog-kind">{kindText(entry.kind)}</span>
                {(entry.fromState !== null || entry.toState !== null) && (
                  <>
                    {" "}
                    <span className="watchdog-states small">
                      {entry.fromState ?? "—"} → {entry.toState ?? "—"}
                    </span>
                  </>
                )}
                {entry.reason !== null && (
                  <>
                    {" "}
                    <span className="watchdog-reason small">({entry.reason})</span>
                  </>
                )}
                {typeof tool === "string" && (
                  <>
                    {" "}
                    <span className="watchdog-tool small">{tool}</span>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {nextBefore !== null && (
        <button type="button" disabled={loadingOlder} onClick={() => void older()}>
          Older
        </button>
      )}
    </section>
  );
}
