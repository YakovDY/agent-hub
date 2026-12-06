import type { AttentionDetail, AttentionSummary, Project, Session } from "@agent-hub/contract";
import { type CSSProperties, type FormEvent, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { buildAnswers, type QuestionPick } from "./question-form.ts";
import { fallbackLabel, relativeSince, sessionLabel } from "./SessionRow.tsx";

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
  /** `kind` question: Submit, as allow with `answers` (AD-55). */
  onAnswer: (answers: Record<string, string>) => void;
}

const ANSWER_AT_TEXT: Record<string, string> = {
  host: "in the agent's host",
  phpstorm: "in PhpStorm",
  terminal: "in the terminal",
  background: "in the background session",
};

/**
 * The question form (AD-55): per question its header and text, radios or checkboxes with label
 * and description, an "Other" free text; Submit is allow with the built answers, disabled until
 * every question has one; Decline is a deny. All agent text renders as text.
 */
function QuestionForm({
  id,
  detail,
  disabled,
  onAnswer,
  onDecline,
}: {
  id: string;
  detail: AttentionDetail;
  disabled: boolean;
  onAnswer: (answers: Record<string, string>) => void;
  onDecline: () => void;
}) {
  const [picks, setPicks] = useState<Record<string, QuestionPick | undefined>>({});
  const answers = buildAnswers(detail.questions, picks);

  function update(question: string, change: (pick: QuestionPick) => QuestionPick) {
    setPicks((current) => ({
      ...current,
      [question]: change(current[question] ?? { labels: [], other: "" }),
    }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!disabled && answers !== null) onAnswer(answers);
  }

  return (
    <form className="attention-question" onSubmit={submit} aria-label="Answer the question">
      {detail.questions.map((question, index) => {
        const name = `${id}-q${index}`;
        const pick = picks[question.question];
        return (
          <fieldset key={question.question} className="question-fieldset" disabled={disabled}>
            <legend>
              {question.header !== null && <span className="chip">{question.header}</span>}{" "}
              <span className="question-text">{question.question}</span>
            </legend>
            {question.options.map((option) => (
              <label key={option.label} className="question-option">
                <input
                  type={question.multiSelect ? "checkbox" : "radio"}
                  name={name}
                  checked={pick?.labels.includes(option.label) ?? false}
                  onChange={(e) =>
                    update(question.question, (p) => ({
                      ...p,
                      labels: question.multiSelect
                        ? e.target.checked
                          ? [...p.labels, option.label]
                          : p.labels.filter((l) => l !== option.label)
                        : [option.label],
                    }))
                  }
                />{" "}
                <span className="question-label">{option.label}</span>
                {option.description !== null && (
                  <span className="muted small"> — {option.description}</span>
                )}
              </label>
            ))}
            <label className="question-option">
              <span className="muted small">Other:</span>{" "}
              <input
                type="text"
                value={pick?.other ?? ""}
                maxLength={4000}
                aria-label={`Other answer for ${question.question}`}
                onChange={(e) =>
                  update(question.question, (p) => ({ ...p, other: e.target.value }))
                }
              />
            </label>
          </fieldset>
        );
      })}
      <div className="attention-actions">
        <button type="submit" disabled={disabled || answers === null}>
          Submit
        </button>
        <button type="button" disabled={disabled} onClick={onDecline}>
          Decline
        </button>
      </div>
    </form>
  );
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
  onAnswer,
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
          <strong>
            {session
              ? sessionLabel(session, project?.name)
              : fallbackLabel(summary.sessionId, project?.name)}
          </strong>
          {project && session?.title && <span className="muted small"> · {project.name}</span>}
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
          {summary.kind === "question" ? (
            <>
              {!summary.answerable && summary.answerAt !== null && (
                <p className="muted small attention-answer-at">
                  The hub cannot answer this question; answer it{" "}
                  {ANSWER_AT_TEXT[summary.answerAt] ?? summary.answerAt}.
                </p>
              )}
              <QuestionForm
                id={summary.id}
                detail={detail}
                disabled={disabled}
                onAnswer={onAnswer}
                onDecline={() => onDeny("")}
              />
            </>
          ) : (
            <>
              {!summary.answerable && summary.answerAt !== null && (
                <p className="muted small attention-answer-at">
                  The hub cannot answer this request; answer it{" "}
                  {ANSWER_AT_TEXT[summary.answerAt] ?? summary.answerAt}.
                </p>
              )}
              <pre className="attention-input">{detail.inputText}</pre>
              {detail.cut && <p className="muted small">The input is cut at 64 KiB.</p>}
              <div className="attention-actions">
                <button type="button" disabled={disabled} onClick={() => onAllow()}>
                  Allow
                </button>
                {/* The plugin route takes no session-scope suggestions (story 3.4). */}
                {(summary.channel === "route" ? [] : detail.suggestions).map((suggestion) => (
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
