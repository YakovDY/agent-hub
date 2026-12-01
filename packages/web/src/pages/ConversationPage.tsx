import type { ConversationItem } from "@agent-hub/contract";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchConversation, fetchSubagentConversation } from "../api/conversation.ts";
import { events, useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { Markdown } from "../components/Markdown.tsx";
import { sessionLabel } from "../components/SessionRow.tsx";
import { linkTo, sessionPath, subagentPath } from "../router.ts";
import { type ConversationState, ConversationStore } from "../state/conversation.ts";

/** What a failed conversation read means to the user; the core's code is always shown. */
export function conversationFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "session_not_found") {
      return "The hub does not know this session, or it is outside every registered project (session_not_found).";
    }
    if (error.code === "subagent_not_found") {
      return "This session has no such subagent trace (subagent_not_found).";
    }
    if (error.code === "transcript_unavailable") {
      return "The session's transcript could not be read; it may have been deleted (transcript_unavailable).";
    }
    return `The core refused this (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

function time(at: string | null) {
  if (at === null) return null;
  return (
    <time dateTime={at} className="item-time">
      {new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
}

const USER_LABEL: Record<string, string> = {
  hub: "You (hub)",
  elsewhere: "You",
  agent: "Agent",
};

/** One item as the core sent it; agent content renders as text or safe Markdown only. */
export function ConversationItemView({
  item,
  sessionId,
  results,
}: {
  item: ConversationItem;
  sessionId: string;
  /** `isError` of the held `tool_result` items by `toolUseId` (a link's later status). */
  results?: ReadonlyMap<string, boolean>;
}) {
  const cut = item.cut ? <span className="tag">cut</span> : null;
  switch (item.kind) {
    case "user_text":
      return (
        <div className="item item-user">
          <div className="item-head">
            <strong>{USER_LABEL[item.origin ?? "elsewhere"] ?? "You"}</strong> {time(item.at)} {cut}
          </div>
          <Markdown text={item.text ?? ""} />
        </div>
      );
    case "assistant_text":
      return (
        <div className="item item-assistant">
          <div className="item-head">
            <strong>Claude</strong> {time(item.at)} {cut}
          </div>
          <Markdown text={item.text ?? ""} />
        </div>
      );
    case "thinking":
      return (
        <details className="item item-collapsed">
          <summary>
            Thinking{item.thinking?.redacted ? " (redacted)" : ""}
            {item.thinking && item.thinking.chars > 0 ? ` · ${item.thinking.chars} chars` : ""}
          </summary>
          <p className="muted small">The hub does not show thinking text.</p>
        </details>
      );
    case "tool_call":
      return (
        <details className="item item-collapsed">
          <summary>
            Tool · {item.tool?.name ?? "?"} {cut}
          </summary>
          <pre>{item.tool?.inputPreview ?? ""}</pre>
          {item.tool?.filePaths && item.tool.filePaths.length > 0 && (
            <ul className="file-paths">
              {item.tool.filePaths.map((path) => (
                <li key={path} className="path">
                  {path}
                </li>
              ))}
            </ul>
          )}
        </details>
      );
    case "tool_result":
      return (
        <details className="item item-collapsed">
          <summary>
            Result{item.result?.isError ? " · error" : ""} {cut}
          </summary>
          <pre>{item.result?.summary ?? ""}</pre>
        </details>
      );
    case "subagent_link": {
      const sub = item.subagent;
      const label = sub?.description ?? sub?.agentType ?? "Subagent";
      // A link streamed while running is never re-sent: a later result held here ends it.
      const resultError = sub ? results?.get(sub.toolUseId) : undefined;
      const status =
        sub?.status === "running" && resultError !== undefined
          ? resultError
            ? "failed"
            : "done"
          : (sub?.status ?? "running");
      return (
        <div className="item item-subagent">
          <span className={`state-chip subagent-${status}`}>{status}</span>{" "}
          {sub?.agentId ? (
            <a
              href={subagentPath(sessionId, sub.agentId)}
              onClick={linkTo(subagentPath(sessionId, sub.agentId))}
            >
              Subagent · {label}
            </a>
          ) : (
            <span>
              Subagent · {label}{" "}
              {status === "running" ? "(trace not available yet)" : "(reload to open its trace)"}
            </span>
          )}
          {sub?.agentType ? <span className="muted small"> · {sub.agentType}</span> : null}
        </div>
      );
    }
    case "system_notice":
      return (
        <div className="item item-notice muted small">
          [{item.notice?.subtype ?? "notice"}]{item.text ? ` ${item.text}` : ""}
        </div>
      );
    default:
      return (
        <div className="item item-notice muted small">
          Unrecognized item ({item.raw?.type ?? "?"}
          {item.raw?.subtype ? ` / ${item.raw.subtype}` : ""})
        </div>
      );
  }
}

/**
 * The panel's status line with a Reload of the newest page (for the session panel too: it
 * resolves subagent links streamed before their trace existed).
 */
export function ConversationStatus({
  state,
  onReload,
}: {
  state: Pick<ConversationState, "live" | "stream" | "truncated">;
  onReload: () => void;
}) {
  return (
    <p className="muted small">
      {state.live ? "live" : "not live"}
      {state.stream.status === "active" ? " · following" : ""}
      {state.stream.status === "refused"
        ? ` · live updates refused (${state.stream.reason ?? "unknown"})`
        : ""}
      {state.truncated ? " · some items were cut" : ""}
      {" · "}
      <button type="button" className="link-button" onClick={onReload}>
        Reload
      </button>
    </p>
  );
}

/** The items in order, with "load earlier" while an older page exists. */
export function ConversationItems({
  items,
  sessionId,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
}: {
  items: readonly ConversationItem[];
  sessionId: string;
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
}) {
  const results = new Map<string, boolean>();
  for (const held of items) {
    if (held.kind === "tool_result" && held.result) {
      results.set(held.result.toolUseId, held.result.isError);
    }
  }
  return (
    <>
      {hasEarlier && (
        <button type="button" disabled={loadingEarlier} onClick={onLoadEarlier}>
          {loadingEarlier ? "Loading…" : "Load earlier"}
        </button>
      )}
      <ol className="conversation">
        {items.map((item) => (
          <li key={item.itemId} data-item-id={item.itemId} data-kind={item.kind}>
            <ConversationItemView item={item} sessionId={sessionId} results={results} />
          </li>
        ))}
      </ol>
    </>
  );
}

/**
 * `/sessions/:sessionId` (live, beside the sidebar) and `/sessions/:id/subagents/:agentId`
 * (read-only trace): the core's pages, then live items appended as they arrive.
 */
export function ConversationPanel({
  sessionId,
  agentId,
}: {
  sessionId: string;
  agentId: string | null;
}) {
  const { sessions } = useRoster();
  const store = useMemo(
    () =>
      new ConversationStore({
        sessionId,
        agentId,
        loadPage: (before) =>
          session.authed((token) =>
            agentId === null
              ? fetchConversation(token, sessionId, { before })
              : fetchSubagentConversation(token, sessionId, agentId, { before }),
          ),
        ...(agentId === null ? { socket: events } : {}),
        describeError: conversationFailureText,
      }),
    [sessionId, agentId],
  );
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const title = rosterSession ? sessionLabel(rosterSession) : sessionId.slice(0, 8);

  return (
    <section className="conversation-panel" aria-label="Conversation">
      <p className="muted small">
        {agentId === null ? (
          <a href="/" onClick={linkTo("/")}>
            ← Close
          </a>
        ) : (
          <a href={sessionPath(sessionId)} onClick={linkTo(sessionPath(sessionId))}>
            ← Back to the session
          </a>
        )}
      </p>
      <h2>
        {title}
        {agentId !== null ? ` · subagent ${agentId.slice(0, 8)}` : ""}
      </h2>
      <ConversationStatus state={state} onReload={() => void store.reload()} />
      {state.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
      {state.phase === "loading" && <p className="muted">Loading…</p>}
      {state.phase === "ready" && state.items.length === 0 && (
        <p className="muted">Nothing in this conversation yet.</p>
      )}
      <ConversationItems
        items={state.items}
        sessionId={sessionId}
        hasEarlier={state.olderCursor !== null}
        loadingEarlier={state.loadingEarlier}
        onLoadEarlier={() => void store.loadEarlier()}
      />
    </section>
  );
}
