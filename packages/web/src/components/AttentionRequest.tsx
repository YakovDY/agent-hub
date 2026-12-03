import type { Attention, AttentionSummary } from "@agent-hub/contract";
import { useEffect, useState } from "react";
import { answerAttention, fetchAttention } from "../api/attention.ts";
import { newCommandId } from "../api/client.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { AttentionCard, attentionFailureText } from "./AttentionCard.tsx";
import { useNow } from "./SessionRow.tsx";

/**
 * One request as a live card: loads its detail, sends the answer (allow, deny, answers) and
 * fades when it resolves. Used by `/attention/:id` and, pinned above the composer, by the
 * conversation view: one answer path for both.
 */
export function AttentionRequest({
  attentionId,
  linkDown = false,
  send: sendVia = (run) => run(newCommandId()),
}: {
  attentionId: string;
  /** The phone's link is not live: the card's controls are disabled (AD-77). */
  linkDown?: boolean;
  /** Runs the answer; the phone resends it across a dropped link with the same `commandId`. */
  send?: <T>(run: (commandId: string) => Promise<T>) => Promise<T>;
}) {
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
    answers?: Record<string, string>;
  }) {
    setBusy(true);
    setError(null);
    try {
      const summary = await sendVia((commandId) =>
        authSession.authed((token) =>
          answerAttention(token, { attentionId, ...answer, commandId }),
        ),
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
      busy={busy || linkDown}
      error={error}
      onAllow={(suggestionId) =>
        void send(
          suggestionId === undefined ? { behavior: "allow" } : { behavior: "allow", suggestionId },
        )
      }
      onDeny={(message) =>
        void send(message.trim() === "" ? { behavior: "deny" } : { behavior: "deny", message })
      }
      onAnswer={(answers) => void send({ behavior: "allow", answers })}
    />
  );
}
