import {
  type AttentionSummary,
  COMPACTION_SUMMARY_PREFIX,
  type ConversationItem,
  injectedTag,
  type Session,
} from "@agent-hub/contract";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchConversation, fetchOutline, fetchSubagentConversation } from "../api/conversation.ts";
import { continueSession, interruptSession, sendMessage, stopSession } from "../api/sessions.ts";
import { getWatchdogLog } from "../api/watchdog.ts";
import { events, useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AttentionRequest } from "../components/AttentionRequest.tsx";
import { ConversationNav } from "../components/ConversationNav.tsx";
import {
  ConversationScroll,
  type ConversationScrollHandle,
} from "../components/ConversationScroll.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { fallbackLabel, sessionLabel } from "../components/SessionRow.tsx";
import { SessionWarning } from "../components/SessionWarning.tsx";
import { WatchdogLog } from "../components/WatchdogLog.tsx";
import { linkTo, sessionFilePath, sessionPath, subagentPath } from "../router.ts";
import { type ConversationState, ConversationStore } from "../state/conversation.ts";
import { groupItems } from "../state/conversation-groups.ts";
import { ArtifactsPanel } from "./ArtifactPage.tsx";
import { useCloseOnRemoval } from "./closeOnRemoval.ts";
import { continueFailureText } from "./continueFailure.ts";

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
    case "user_text": {
      const tag = injectedTag(item.text ?? "");
      if (tag !== null || (item.text ?? "").trimStart().startsWith(COMPACTION_SUMMARY_PREFIX)) {
        // A command echo or the compaction summary: an action, shown as inert text.
        return (
          <details className="item item-collapsed">
            <summary>{tag !== null ? `Command · ${tag}` : "Compaction summary"}</summary>
            <pre>{item.text}</pre>
          </details>
        );
      }
      return (
        <div className="item item-user">
          <div className="item-head">
            <strong>{USER_LABEL[item.origin ?? "elsewhere"] ?? "You"}</strong> {time(item.at)} {cut}
          </div>
          <Markdown text={item.text ?? ""} />
        </div>
      );
    }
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
                  {/* Opened through the confined /file route, in the artifact viewer. */}
                  <a
                    href={sessionFilePath(sessionId, path)}
                    onClick={linkTo(sessionFilePath(sessionId, path))}
                  >
                    {path}
                  </a>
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
  inline = false,
}: {
  state: Pick<ConversationState, "live" | "stream" | "truncated">;
  onReload: () => void;
  /** A `span` for a row of its own parent's, instead of a paragraph. */
  inline?: boolean;
}) {
  const Tag = inline ? "span" : "p";
  return (
    <Tag className="muted small conversation-status">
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
    </Tag>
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
        {groupItems(items).map((group) =>
          group.type === "item" ? (
            <li
              key={group.item.itemId}
              data-item-id={group.item.itemId}
              data-kind={group.item.kind}
            >
              <ConversationItemView item={group.item} sessionId={sessionId} results={results} />
            </li>
          ) : (
            // Keyed by the first item so a group that grows while streaming keeps its open state.
            <li
              key={group.items[0]?.itemId}
              data-group-id={group.items[0]?.itemId}
              data-kind="actions"
            >
              <details className="item item-actions">
                <summary>Actions ({group.items.length})</summary>
                <ol>
                  {group.items.map((item) => (
                    <li key={item.itemId} data-item-id={item.itemId} data-kind={item.kind}>
                      <ConversationItemView item={item} sessionId={sessionId} results={results} />
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          ),
        )}
      </ol>
    </>
  );
}

const STEER_REASON_TEXT: Record<string, string> = {
  not_live: "The session is not running",
  terminal_session: "This session runs in a terminal; the hub cannot type into it",
  background_session: "This is a background session; the hub cannot type into it",
  plugin_route_missing: "The IDE plugin does not offer messaging for this session",
  plugin_route_failing: "The IDE plugin's control route does not answer",
  host_unreachable: "The hub cannot reach this session's host",
};

/** Why the controls are disabled, with the core's reason code. */
export function steerReasonText(reason: string | null): string | null {
  if (reason === null) return null;
  return `${STEER_REASON_TEXT[reason] ?? "The hub cannot steer this session"} (${reason}).`;
}

const STEER_CODE_TEXT: Record<string, string> = {
  session_not_live: "The session is not running",
  session_not_working: "The session is not working",
  channel_busy: "The session is not accepting input right now",
  channel_failed: "The session's channel did not answer",
  unsupported: "The hub cannot steer this session",
  not_hub_held: "No hub host holds this session",
};

/** What a failed steer command means to the user; the core's code is always shown. */
export function steerFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    return `${STEER_CODE_TEXT[error.code] ?? "The core refused this"} (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

/** `steer` of a session the conversation page shows but the roster does not (from history). */
export const CONTINUE_ONLY: Session["steer"] = Object.freeze({
  message: false,
  interrupt: false,
  continue: true,
  stop: false,
  reason: "not_live",
});

/**
 * What the conversation panel shows under the items: the warning banner of a roster session
 * (null without one), and the composer's input — the roster session itself, a continue-only
 * composer for a session opened from history that the roster lacks once its page loaded as
 * not live, or none (a subagent trace, a page still loading or failed, or a live session the
 * roster does not show yet).
 */
export function panelControls(
  agentId: string | null,
  rosterSession: Session | undefined,
  page: Pick<ConversationState, "phase" | "live">,
): { warning: string | null; composer: Pick<Session, "steer"> | null } {
  if (agentId !== null) return { warning: null, composer: null };
  if (rosterSession) return { warning: rosterSession.warning, composer: rosterSession };
  if (page.phase === "ready" && !page.live) {
    return { warning: null, composer: { steer: CONTINUE_ONLY } };
  }
  return { warning: null, composer: null };
}

/** What the composer does: message a live session, continue a resting one, or nothing. */
export type ComposerMode = "message" | "continue" | "none";

export function composerMode(steer: Session["steer"], canContinue: boolean): ComposerMode {
  if (steer.message) return "message";
  if (steer.continue && canContinue) return "continue";
  return "none";
}

/**
 * The command the composer's button sends for `text` in `mode`, or null when there is nothing
 * to send: `continue` posts `sessions.continue` and never a message.
 */
export function composerAction(
  mode: ComposerMode,
  text: string,
  handlers: {
    onSend: (text: string) => Promise<unknown>;
    onContinue?: ((text: string) => Promise<unknown>) | undefined;
  },
): (() => Promise<unknown>) | null {
  if (text.trim().length === 0) return null;
  const { onSend, onContinue } = handlers;
  if (mode === "message") return () => onSend(text);
  if (mode === "continue" && onContinue) return () => onContinue(text);
  return null;
}

/**
 * Composer, Interrupt and Stop for a roster session, enabled only as its `steer` says; when
 * a control is disabled the panel shows `steer.reason` (arch-epic Web client additions). A
 * session that cannot take a message but can be continued (`steer.continue`) keeps the
 * composer: its button reads "Continue" and posts `sessions.continue` with the text, never a
 * message (a message to an asleep session is a continue request, R2).
 */
export function SteerControls({
  session: target,
  onSend,
  onInterrupt,
  onStop,
  onContinue,
  showInterrupt = true,
}: {
  session: Pick<Session, "steer">;
  onSend: (text: string) => Promise<unknown>;
  onInterrupt: () => Promise<unknown>;
  onStop: () => Promise<unknown>;
  onContinue?: (text: string) => Promise<unknown>;
  /** The phone header carries Interrupt, so the composer hides its own there. */
  showInterrupt?: boolean;
}) {
  const { steer } = target;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = steerReasonText(steer.reason);
  const mode = composerMode(steer, onContinue !== undefined);
  const continuing = mode === "continue";
  const writable = mode !== "none";

  async function run(
    action: () => Promise<unknown>,
    after?: () => void,
    describe: (failure: unknown) => string = steerFailureText,
  ) {
    setBusy(true);
    setError(null);
    try {
      await action();
      after?.();
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const action = busy ? null : composerAction(mode, text, { onSend, onContinue });
    if (action === null) return;
    void run(action, () => setText(""), continuing ? continueFailureText : steerFailureText);
  }

  return (
    <form
      className="composer"
      onSubmit={submit}
      aria-label={continuing ? "Continue the session" : "Message the agent"}
    >
      {writable && (
        <textarea
          rows={3}
          value={text}
          placeholder={
            continuing ? "Continue this session in the hub with a message…" : "Message the agent…"
          }
          onChange={(e) => setText(e.target.value)}
        />
      )}
      <div className="composer-actions">
        {writable && (
          <button type="submit" disabled={busy || text.trim().length === 0}>
            {continuing ? "Continue" : "Send"}
          </button>
        )}
        {showInterrupt && (steer.interrupt || writable) && (
          <button
            type="button"
            disabled={!steer.interrupt || busy}
            title={steer.interrupt ? undefined : (reason ?? "The session is not working.")}
            onClick={() => void run(onInterrupt)}
          >
            Interrupt
          </button>
        )}
        {(steer.stop || writable) && (
          <button
            type="button"
            disabled={!steer.stop || busy}
            title={steer.stop ? undefined : (reason ?? undefined)}
            onClick={() => void run(onStop)}
          >
            Stop
          </button>
        )}
      </div>
      {reason && !steer.message && <p className="muted small steer-reason">{reason}</p>}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * Every open request of the session (its subagents' included), pinned above the composer as the
 * same card as `/attention/:id` (E03 story 3, AD-55): it is gone once the request leaves the
 * open list.
 */
export function PinnedRequests({
  sessionId,
  attention,
  renderRequest = (id) => <AttentionRequest attentionId={id} />,
}: {
  sessionId: string;
  attention: readonly AttentionSummary[];
  /** The card of one request (a test stand-in for the live `AttentionRequest`). */
  renderRequest?: (attentionId: string) => ReactNode;
}) {
  const mine = attention.filter((a) => a.sessionId === sessionId && a.state === "open");
  if (mine.length === 0) return null;
  return (
    <section className="pinned-requests" aria-label="Waiting for your answer">
      {mine.map((request) => (
        <div key={request.id} className="pinned-request" data-attention-id={request.id}>
          {renderRequest(request.id)}
        </div>
      ))}
    </section>
  );
}

/** The conversation store of a session or subagent, started while mounted, and its state. */
export function useConversation(
  sessionId: string,
  agentId: string | null,
): { store: ConversationStore; state: ConversationState } {
  const store = useMemo(
    () =>
      new ConversationStore({
        sessionId,
        agentId,
        loadPage: (before, limit) =>
          session.authed((token) =>
            agentId === null
              ? fetchConversation(token, sessionId, { before, limit })
              : fetchSubagentConversation(token, sessionId, agentId, { before, limit }),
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
  return { store, state };
}

/**
 * The conversation proper, shared by the desktop panel and the phone page: status line, the
 * error, anchors and search (a session's own conversation only), and the scroll area with the
 * items. The caller puts it in a column whose height is bounded; the area scrolls by itself.
 */
export function ConversationView({
  store,
  state,
  sessionId,
  agentId,
  compact = false,
  navExtra,
}: {
  store: ConversationStore;
  state: ConversationState;
  sessionId: string;
  agentId: string | null;
  /** The phone: status and navigation in one row, search and lists open from a button. */
  compact?: boolean;
  /** Compact only: shown in the opened navigation block. */
  navExtra?: ReactNode;
}) {
  const scroll = useRef<ConversationScrollHandle>(null);
  const jumps = useRef(0);
  const jump = useCallback(
    async (itemId: string) => {
      const mine = ++jumps.current;
      let result = await store.loadUntil(itemId);
      if (result === "missing" && mine === jumps.current) {
        // Not in any older page: it may be newer than the newest held (a lagging stream).
        await store.reload();
        result = await store.loadUntil(itemId);
      }
      if (result === "held" && mine === jumps.current) {
        // After the commit that put the older items on top.
        requestAnimationFrame(() => {
          if (mine === jumps.current) scroll.current?.scrollToItem(itemId);
        });
      }
      return result;
    },
    [store],
  );
  const status = (
    <ConversationStatus state={state} onReload={() => void store.reload()} inline={compact} />
  );
  return (
    <>
      {!(compact && agentId === null) && status}
      {state.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
      {agentId === null && (
        <ConversationNav
          compact={compact}
          leading={status}
          extra={navExtra}
          disabled={state.phase !== "ready"}
          loadOutline={(q) => session.authed((token) => fetchOutline(token, sessionId, q))}
          onJump={jump}
          getPositions={() => scroll.current?.userPositions() ?? null}
          headItemId={state.items.at(-1)?.itemId ?? null}
          headAt={state.items.at(-1)?.at ?? null}
          describeError={conversationFailureText}
        />
      )}
      <ConversationScroll ref={scroll} items={state.items}>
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
      </ConversationScroll>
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
  const { sessions, attention, subagents, projects, phase: rosterPhase } = useRoster();
  const [tab, setTab] = useState<"conversation" | "watchdog">("conversation");
  const agentTypes = useMemo(
    () =>
      new Map(
        subagents.filter((a) => a.sessionId === sessionId).map((a) => [a.agentId, a.agentType]),
      ),
    [subagents, sessionId],
  );
  const { store, state } = useConversation(sessionId, agentId);
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const projectName = projects.find((p) => p.projectId === rosterSession?.projectId)?.name;
  const title = rosterSession
    ? sessionLabel(rosterSession, projectName)
    : fallbackLabel(sessionId, projectName);
  const controls = panelControls(agentId, rosterSession, state);
  // FB-16: the conversation closes with its session (also from one of its subagent traces).
  useCloseOnRemoval(sessionId, "/");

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
      {agentId === null && (
        <div className="conversation-tabs" role="tablist" aria-label="Session views">
          {(["conversation", "watchdog"] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              className={tab === name ? "tab active" : "tab"}
              onClick={() => setTab(name)}
            >
              {name === "conversation" ? "Conversation" : "Watchdog"}
            </button>
          ))}
        </div>
      )}
      {agentId === null && tab === "watchdog" && (
        <div className="panel-scroll">
          <WatchdogLog
            sessionId={sessionId}
            loadPage={(before) =>
              session.authed((token) => getWatchdogLog(token, sessionId, { before }))
            }
            socket={events}
            agentTypes={agentTypes}
            phase={rosterPhase}
          />
        </div>
      )}
      {agentId === null && tab === "conversation" && (
        <details className="shared-files">
          <summary>Shared files</summary>
          <ArtifactsPanel sessionId={sessionId} />
        </details>
      )}
      {(agentId !== null || tab === "conversation") && (
        <>
          <ConversationView store={store} state={state} sessionId={sessionId} agentId={agentId} />
          <div className="panel-foot">
            {controls.warning !== null && <SessionWarning warning={controls.warning} />}
            {agentId === null && <PinnedRequests sessionId={sessionId} attention={attention} />}
            {controls.composer !== null && (
              <SteerControls
                session={controls.composer}
                onSend={(text) => session.authed((token) => sendMessage(token, sessionId, text))}
                onInterrupt={() => session.authed((token) => interruptSession(token, sessionId))}
                onStop={() => session.authed((token) => stopSession(token, sessionId))}
                onContinue={(text) =>
                  session.authed((token) => continueSession(token, { sessionId, text }))
                }
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
