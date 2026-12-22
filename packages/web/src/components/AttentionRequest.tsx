import type { Attention, AttentionSummary } from "@agent-hub/contract";
import { useEffect, useState } from "react";
import { answerAttention, fetchAttention } from "../api/attention.ts";
import { newCommandId } from "../api/client.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import { agentNameShown, providerOfSession } from "../providers/capabilities.ts";
import { projectMachine, requestBlockedBy } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { AttentionCard, attentionFailureText } from "./AttentionCard.tsx";
import { useNow } from "./SessionRow.tsx";

/** The already-answered note shows above the card of an alert's request that was answered before. */
export function showsAlreadyAnswered(
  noteAlreadyAnswered: boolean,
  answeredBeforeOpen: boolean | null,
): boolean {
  return noteAlreadyAnswered && answeredBeforeOpen === true;
}

/**
 * One request as a live card: loads its detail, sends the answer (allow, deny, answers) and
 * fades when it resolves. Used by `/attention/:id` and, pinned above the composer, by the
 * conversation view: one answer path for both.
 */
export function AttentionRequest({
  attentionId,
  linkDown = false,
  send: sendVia = (run) => run(newCommandId()),
  noteAlreadyAnswered = false,
  variant = "full",
}: {
  attentionId: string;
  /** The phone's link is not live: the card's controls are disabled (AD-77). */
  linkDown?: boolean;
  /** Runs the answer; the phone resends it across a dropped link with the same `commandId`. */
  send?: <T>(run: (commandId: string) => Promise<T>) => Promise<T>;
  /**
   * A tapped alert for a request that was answered meanwhile says it was already answered above its
   * card (E06 AD-74); set where the request is opened from an alert (`/m/a/:id`).
   */
  noteAlreadyAnswered?: boolean;
  /** `pinned`: the compact card above a conversation's composer (FB-23). */
  variant?: "full" | "pinned";
}) {
  const { attention, resolvedAttention, projects, sessions, phase } = useRoster();
  const providers = useProviders();
  const now = useNow(15_000);
  const [loaded, setLoaded] = useState<Attention | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<AttentionSummary | null>(null);
  const [answeredBeforeOpen, setAnsweredBeforeOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = attention.find((a) => a.id === attentionId);
  const resolved = answered ?? resolvedAttention[attentionId] ?? null;
  // Left the open list without a resolve event seen here (a snapshot reload): read it again.
  const stale = phase === "live" && open === undefined && loaded?.summary.state === "open";

  // FB-83: a computer's request has no text while it is away; its return reads it again.
  const blocked = open !== undefined && requestBlockedBy(providers, projects, open) !== null;
  const [retries, setRetries] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these triggers the re-read.
  useEffect(() => {
    let cancelled = false;
    authSession
      .authed((token) => fetchAttention(token, attentionId))
      .then((read) => {
        if (cancelled) return;
        setLoaded(read);
        setLoadError(null);
        // Decided once, when the request is first read: answered before this page opened.
        setAnsweredBeforeOpen(
          (known) =>
            known ??
            (read.summary.state === "answered_in_hub" ||
              read.summary.state === "answered_elsewhere"),
        );
      })
      .catch((failure: unknown) => {
        if (!cancelled) setLoadError(attentionFailureText(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [attentionId, stale, blocked, retries]);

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
      <p className="muted">{t("common.loading")}</p>
    );
  }
  const agent = providerOfSession(
    providers,
    sessions.find((s) => s.sessionId === summary.sessionId),
    summary.sessionId,
  );
  const project = projects.find((p) => p.projectId === summary.projectId);
  const machine = projectMachine(providers, project);
  // The text of a computer's request is asked for each time, so the read can fail on its own.
  const unread = machine !== null && !loaded?.detail && loadError !== null;
  return (
    <>
      {showsAlreadyAnswered(noteAlreadyAnswered, answeredBeforeOpen) && (
        <p className="attention-resolved" role="status">
          {t("attention.alreadyAnswered")}
        </p>
      )}
      <AttentionCard
        summary={summary}
        detail={loaded?.detail ?? null}
        project={project}
        machine={machine}
        blocked={blocked}
        {...(unread
          ? {
              onRetry: () => {
                setLoadError(null);
                setRetries((n) => n + 1);
              },
            }
          : {})}
        session={sessions.find((s) => s.sessionId === summary.sessionId)}
        provider={agent}
        agentName={agentNameShown(providers, agent)}
        resolved={resolved}
        now={now}
        variant={variant}
        busy={busy || linkDown}
        error={error ?? (unread && !blocked ? loadError : null)}
        onAllow={(suggestionId) =>
          void send(
            suggestionId === undefined
              ? { behavior: "allow" }
              : { behavior: "allow", suggestionId },
          )
        }
        onDeny={(message) =>
          void send(message.trim() === "" ? { behavior: "deny" } : { behavior: "deny", message })
        }
        onAnswer={(answers) => void send({ behavior: "allow", answers })}
      />
    </>
  );
}
