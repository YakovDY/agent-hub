import type { Session } from "@agent-hub/contract";
import { useState } from "react";
import { continueSession, interruptSession, sendMessage, stopSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { sessionLabel } from "../components/SessionRow.tsx";
import { SessionWarning } from "../components/SessionWarning.tsx";
import {
  ConversationItems,
  ConversationStatus,
  PinnedRequests,
  panelControls,
  SteerControls,
  steerFailureText,
  useConversation,
} from "../pages/ConversationPage.tsx";
import { linkTo, sessionPath } from "../router.ts";
import { useLink } from "./link-health.ts";
import { LiveRequest } from "./PhoneAttention.tsx";

/** Interrupt in the header, enabled only as the session's `steer` says. */
export function InterruptButton({
  steer,
  onInterrupt,
}: {
  steer: Session["steer"];
  onInterrupt: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function press() {
    setBusy(true);
    setError(null);
    try {
      await onInterrupt();
    } catch (failure) {
      setError(steerFailureText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" disabled={!steer.interrupt || busy} onClick={() => void press()}>
        Interrupt
      </button>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Artifacts and history live in the desktop layout. */
export function DesktopLink({ sessionId }: { sessionId: string }) {
  return (
    <p className="muted small">
      <a className="phone-link" href={sessionPath(sessionId)}>
        Open in the desktop layout
      </a>{" "}
      for files and history.
    </p>
  );
}

/** `/m/s/:id`: the conversation of a session in one column. */
export function PhoneConversation({ sessionId }: { sessionId: string }) {
  const { sessions, attention } = useRoster();
  const { live } = useLink();
  const { store, state } = useConversation(sessionId, null);
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const title = rosterSession ? sessionLabel(rosterSession) : sessionId.slice(0, 8);
  const controls = panelControls(null, rosterSession, state);
  const interrupt = () => authSession.authed((token) => interruptSession(token, sessionId));
  return (
    <section className="conversation-panel" aria-label="Conversation">
      <header className="phone-conversation-head">
        <a className="phone-link" href="/m/sessions" onClick={linkTo("/m/sessions")}>
          ← Sessions
        </a>
        <h2>{title}</h2>
        {rosterSession && <InterruptButton steer={rosterSession.steer} onInterrupt={interrupt} />}
      </header>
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
      {controls.warning !== null && <SessionWarning warning={controls.warning} />}
      <PinnedRequests
        sessionId={sessionId}
        attention={attention}
        renderRequest={(id) => <LiveRequest attentionId={id} live={live} />}
      />
      {controls.composer !== null && (
        <SteerControls
          session={controls.composer}
          showInterrupt={false}
          onSend={(text) => authSession.authed((token) => sendMessage(token, sessionId, text))}
          onInterrupt={interrupt}
          onStop={() => authSession.authed((token) => stopSession(token, sessionId))}
          onContinue={(text) =>
            authSession.authed((token) => continueSession(token, { sessionId, text }))
          }
        />
      )}
      <DesktopLink sessionId={sessionId} />
    </section>
  );
}
