import type { Attention, AttentionSummary } from "@agent-hub/contract";
import { useEffect, useState } from "react";
import { answerAttention, fetchAttention } from "../api/attention.ts";
import { ApiError, newCommandId } from "../api/client.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import { agentNameShown, providerOfSession } from "../providers/capabilities.ts";
import { type ProjectMachine, projectMachine, requestBlockedBy } from "../providers/machines.ts";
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
 * FB-83: why a card has no text although its request is open, in words; null when the plain
 * loading line is right. A detail read on demand can fail (503 `channel_failed`), and any read
 * of a computer's request can.
 */
export function unreadText(machine: ProjectMachine | null): string {
  return machine === null
    ? t("attention.unread")
    : t("attention.unreadFrom", { name: machine.label });
}

/** The hub has no such request (any more): reading it again cannot help. */
function isUnknown(failure: unknown): boolean {
  return failure instanceof ApiError && failure.code === "attention_not_found";
}

/**
 * What the card shows: the open request, else the one read before, else how it ended. Null when
 * the hub no longer knows it (its project or computer was removed): nothing is left to answer.
 */
export function shownSummary(
  open: AttentionSummary | undefined,
  loaded: AttentionSummary | null,
  resolved: AttentionSummary | null,
  failure: unknown,
): AttentionSummary | null {
  if (open !== undefined) return open;
  if (resolved === null && isUnknown(failure)) return null;
  return loaded ?? resolved;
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
  const [failure, setFailure] = useState<unknown>(null);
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
        setFailure(null);
        // Decided once, when the request is first read: answered before this page opened.
        setAnsweredBeforeOpen(
          (known) =>
            known ??
            (read.summary.state === "answered_in_hub" ||
              read.summary.state === "answered_elsewhere"),
        );
      })
      .catch((cause: unknown) => {
        if (!cancelled) setFailure(cause);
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

  const retry = () => {
    setFailure(null);
    setRetries((n) => n + 1);
  };

  const summary = shownSummary(open, loaded?.summary ?? null, resolved, failure);
  if (summary === null) {
    return failure !== null ? (
      <>
        <p className="error" role="alert">
          {failure instanceof ApiError && failure.code === "channel_failed"
            ? unreadText(null)
            : attentionFailureText(failure)}
        </p>
        {!isUnknown(failure) && (
          <button type="button" className="btn-ghost" onClick={retry}>
            {t("common.retry")}
          </button>
        )}
      </>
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
  // A detail read on demand can fail while the request stays open: say so and offer a retry.
  const unread = !loaded?.detail && failure !== null ? unreadText(machine) : null;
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
        {...(unread !== null ? { onRetry: retry } : {})}
        session={sessions.find((s) => s.sessionId === summary.sessionId)}
        provider={agent}
        agentName={agentNameShown(providers, agent)}
        resolved={resolved}
        now={now}
        variant={variant}
        busy={busy || linkDown}
        error={error ?? (blocked ? null : unread)}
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
