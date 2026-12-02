import type { AttentionDetail, AttentionSummary, Project, Session } from "@agent-hub/contract";
import { type CSSProperties, type FormEvent, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { relativeSince, sessionLabel } from "./SessionRow.tsx";

const ATTENTION_CODE_TEXT: Record<string, string> = {
  already_resolved: "This request was already answered or closed",
  attention_not_found: "The hub does not know this request",
  channel_failed: "The agent's host did not take the answer; try again",
  not_answerable: "The hub cannot answer this request",
  bad_request: "The hub refused this answer",
  invalid_answers: "These answers do not fit the question",
};

/** What a failed answer means to the user; the core's code is always shown. */
export function attentionFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    return `${ATTENTION_CODE_TEXT[error.code] ?? "The core refused this"} (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

/** Who answered a request that left `open` (the faded card's line). */
export function resolvedText(summary: AttentionSummary): string {
  switch (summary.state) {
    case "answered_in_hub":
      return `Answered in the hub on ${summary.deviceName ?? "a device no longer paired"}`;
    case "answered_elsewhere":
      return "Answered elsewhere";
    case "gone":
      return "No longer waiting";
    default:
      return "Waiting";
  }
}

/** `Permission` / `Question` (open enum: anything else as it is). */
export function kindLabel(kind: string): string {
  if (kind === "permission") return "Permission";
  if (kind === "question") return "Question";
  return kind;
}

export interface AttentionCardProps {
  summary: AttentionSummary;
  /** Null while it loads, and once the request left `open` (its text is dropped). */
  detail: AttentionDetail | null;
  project: Project | undefined;
  session: Session | undefined;
  /** The final summary once the request left `open` while shown: the card fades. */
  resolved: AttentionSummary | null;
  now: number;
  busy: boolean;
  error: string | null;
  onAllow: (suggestionId?: string) => void;
  onDeny: (message: string) => void;
}

/**
 * One request card (arch-epic Web client additions): project colour, session title, subagent
 * label, tool, Claude Code's description and the input — all agent-supplied, all rendered as
 * text — then Allow, Deny with an optional message, and one button per session-scope
 * suggestion. A request resolved while shown fades with who answered.
 */
export function AttentionCard({
  summary,
  detail,
  project,
  session,
  resolved,
  now,
  busy,
  error,
  onAllow,
  onDeny,
}: AttentionCardProps) {
  const [message, setMessage] = useState("");
  const final = resolved ?? (summary.state === "open" ? null : summary);
  const answerable = final === null && summary.answerable;
  const disabled = !answerable || busy;

  function deny(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    onDeny(message);
  }

  return (
    <article
      className={final ? "attention-card resolved" : "attention-card"}
      data-attention-id={summary.id}
      data-state={final?.state ?? summary.state}
      style={{ "--project-color": project?.color } as CSSProperties}
    >
      <header className="attention-head">
        <span className="color-bar" aria-hidden="true" />
        <span className="attention-title">
          <strong>{session ? sessionLabel(session) : summary.sessionId.slice(0, 8)}</strong>
          {project && <span className="muted small"> · {project.name}</span>}
        </span>
        <span className="chip">{kindLabel(summary.kind)}</span>
      </header>
      <p className="attention-meta small">
        <span className="attention-tool">{summary.toolName}</span>
        {summary.agentId !== null && (
          <span className="attention-agent"> · subagent {summary.agentId}</span>
        )}{" "}
        · waiting since{" "}
        <time dateTime={summary.openedAt}>{relativeSince(summary.openedAt, now)}</time>
      </p>
      {final ? (
        <p className="attention-resolved" role="status">
          {resolvedText(final)}
        </p>
      ) : detail === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {detail.title !== null && <p className="attention-description">{detail.title}</p>}
          {detail.description !== null && (
            <p className="attention-description">{detail.description}</p>
          )}
          <pre className="attention-input">{detail.inputText}</pre>
          {detail.cut && <p className="muted small">The input is cut at 64 KiB.</p>}
          <div className="attention-actions">
            <button type="button" disabled={disabled} onClick={() => onAllow()}>
              Allow
            </button>
            {detail.suggestions.map((suggestion) => (
              <button
                key={suggestion.suggestionId}
                type="button"
                className="attention-suggestion"
                disabled={disabled}
                onClick={() => onAllow(suggestion.suggestionId)}
              >
                {suggestion.label}
              </button>
            ))}
          </div>
          <form className="attention-deny" onSubmit={deny} aria-label="Deny with a message">
            <input
              type="text"
              value={message}
              maxLength={4000}
              placeholder="Message to the agent (optional)"
              disabled={disabled}
              onChange={(e) => setMessage(e.target.value)}
            />
            <button type="submit" disabled={disabled}>
              Deny
            </button>
          </form>
        </>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
