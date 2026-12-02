import type { Attention, AttentionSummary, Project, Session } from "@agent-hub/contract";
import { type CSSProperties, useEffect, useState } from "react";
import { answerAttention, fetchAttention } from "../api/attention.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { AttentionCard, attentionFailureText, kindLabel } from "../components/AttentionCard.tsx";
import { relativeSince, sessionLabel, useNow } from "../components/SessionRow.tsx";
import { attentionPath, linkTo } from "../router.ts";

/**
 * The attention list (`/attention`): open requests oldest first, each with its project colour,
 * session title, kind, tool and "waiting since"; a row opens the request's card. Summaries
 * only: the text of a request is read when its card opens (AD-51).
 */
export function AttentionList({
  attention,
  projects,
  sessions,
  now,
}: {
  attention: readonly AttentionSummary[];
  projects: readonly Project[];
  sessions: readonly Session[];
  now: number;
}) {
  const ordered = [...attention].sort(
    (a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || (a.id < b.id ? -1 : 1),
  );
  if (ordered.length === 0) return <p className="muted">No agent is waiting for you.</p>;
  return (
    <ul className="attention-list">
      {ordered.map((item) => {
        const project = projects.find((p) => p.projectId === item.projectId);
        const owner = sessions.find((s) => s.sessionId === item.sessionId);
        return (
          <li
            key={item.id}
            className="attention-row"
            data-attention-id={item.id}
            style={{ "--project-color": project?.color } as CSSProperties}
          >
            <span className="color-bar" aria-hidden="true" />
            <a href={attentionPath(item.id)} onClick={linkTo(attentionPath(item.id))}>
              {owner ? sessionLabel(owner) : item.sessionId.slice(0, 8)}
            </a>
            <span className="small">
              {kindLabel(item.kind)} · {item.toolName}
              {item.agentId !== null ? " · subagent" : ""} · waiting since{" "}
              <time dateTime={item.openedAt}>{relativeSince(item.openedAt, now)}</time>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** `/attention/:attentionId`: one card; loads its detail and sends the answer. */
function AttentionCardPage({ attentionId }: { attentionId: string }) {
  const { attention, resolvedAttention, projects, sessions, phase } = useRoster();
  const now = useNow(15_000);
  const [loaded, setLoaded] = useState<Attention | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<AttentionSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = attention.find((a) => a.id === attentionId);
  const resolved = answered ?? resolvedAttention[attentionId] ?? null;
  // Left the open list without a resolve event seen here (a snapshot reload): read it again.
  const stale = phase === "live" && open === undefined && loaded?.summary.state === "open";

  // biome-ignore lint/correctness/useExhaustiveDependencies: `stale` triggers the re-read.
  useEffect(() => {
    let cancelled = false;
    authSession
      .authed((token) => fetchAttention(token, attentionId))
      .then((read) => {
        if (!cancelled) setLoaded(read);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setLoadError(attentionFailureText(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [attentionId, stale]);

  async function send(answer: {
    behavior: "allow" | "deny";
    message?: string;
    suggestionId?: string;
  }) {
    setBusy(true);
    setError(null);
    try {
      const summary = await authSession.authed((token) =>
        answerAttention(token, { attentionId, ...answer }),
      );
      setAnswered(summary);
    } catch (failure) {
      setError(attentionFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  const summary = open ?? loaded?.summary ?? null;
  if (summary === null) {
    return loadError ? (
      <p className="error" role="alert">
        {loadError}
      </p>
    ) : (
      <p className="muted">Loading…</p>
    );
  }
  return (
    <AttentionCard
      summary={summary}
      detail={loaded?.detail ?? null}
      project={projects.find((p) => p.projectId === summary.projectId)}
      session={sessions.find((s) => s.sessionId === summary.sessionId)}
      resolved={resolved}
      now={now}
      busy={busy}
      error={error}
      onAllow={(suggestionId) =>
        void send(
          suggestionId === undefined ? { behavior: "allow" } : { behavior: "allow", suggestionId },
        )
      }
      onDeny={(message) =>
        void send(message.trim() === "" ? { behavior: "deny" } : { behavior: "deny", message })
      }
    />
  );
}

/** `/attention` and `/attention/:attentionId`. */
export function AttentionPage({ attentionId }: { attentionId: string | null }) {
  const { attention, projects, sessions } = useRoster();
  const now = useNow(15_000);
  return (
    <section>
      <p className="muted small">
        <a href="/" onClick={linkTo("/")}>
          Sessions
        </a>
        {attentionId !== null && (
          <>
            {" "}
            ·{" "}
            <a href={attentionPath()} onClick={linkTo(attentionPath())}>
              Attention ({attention.length})
            </a>
          </>
        )}
      </p>
      {attentionId === null ? (
        <>
          <h2>Attention ({attention.length})</h2>
          <AttentionList attention={attention} projects={projects} sessions={sessions} now={now} />
        </>
      ) : (
        <AttentionCardPage key={attentionId} attentionId={attentionId} />
      )}
    </section>
  );
}
