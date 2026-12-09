import type {
  AttentionDetail,
  AttentionSuggestion,
  AttentionSummary,
  Project,
  Session,
} from "@agent-hub/contract";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { DropButton } from "./DropButton.tsx";
import { buildAnswers, type QuestionPick } from "./question-form.ts";
import { fallbackLabel, relativeSince, sessionLabel } from "./SessionRow.tsx";

const ATTENTION_CODE_TEXT: Record<string, PlainKey> = {
  already_resolved: "errors.attention.already_resolved",
  attention_not_found: "errors.attention.attention_not_found",
  channel_failed: "errors.attention.channel_failed",
  not_answerable: "errors.attention.not_answerable",
  bad_request: "errors.attention.bad_request",
  invalid_answers: "errors.attention.invalid_answers",
};

/** What a failed answer means to the user; the core's code is always shown. */
export function attentionFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = Object.hasOwn(ATTENTION_CODE_TEXT, error.code)
      ? ATTENTION_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", {
      text: t(key ?? "errors.coreRefused"),
      code: error.code,
    });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** Who answered a request that left `open` (the faded card's line). */
export function resolvedText(summary: AttentionSummary): string {
  switch (summary.state) {
    case "answered_in_hub":
      return summary.deviceName === null
        ? t("attention.resolved.answeredInHubUnpaired")
        : t("attention.resolved.answeredInHub", { device: summary.deviceName });
    case "answered_elsewhere":
      return t("attention.resolved.answeredElsewhere");
    case "gone":
      return t("attention.resolved.gone");
    default:
      return t("attention.resolved.waiting");
  }
}

/** `Permission` / `Question` (open enum: anything else as it is). */
export function kindLabel(kind: string): string {
  if (kind === "permission") return t("attention.kind.permission");
  if (kind === "question") return t("attention.kind.question");
  return kind;
}

/** The Ukrainian text of a session-scope suggestion, built from its `scope` and `subject`. */
export function suggestionText(suggestion: AttentionSuggestion): string {
  const subject = suggestion.subject ?? suggestion.label;
  switch (suggestion.scope) {
    case "edits":
      return t("attention.forSession.edits");
    case "rules":
      return t("attention.forSession.rules", { subject });
    case "dirs":
      return t("attention.forSession.dirs", { subject });
    default:
      return t("attention.forSession.other", { subject });
  }
}

/** The session-scope part of the buttons: none, one plain button, or a split button. */
function SessionAllow({
  suggestions,
  disabled,
  onAllow,
  pinned,
}: {
  /** The pinned card sits in a scrolling foot: its menu opens upward. */
  pinned: boolean;
  suggestions: readonly AttentionSuggestion[];
  disabled: boolean;
  onAllow: (suggestionId: string) => void;
}) {
  const [first, ...rest] = suggestions;
  if (first === undefined) return null;
  const text = suggestionText(first);
  const label = t("attention.allowSessionLabel", { text });
  if (rest.length === 0) {
    return (
      <button
        type="button"
        className="attention-suggestion"
        disabled={disabled}
        title={label}
        aria-label={label}
        onClick={() => onAllow(first.suggestionId)}
      >
        {t("attention.allowSession")}
      </button>
    );
  }
  return (
    <DropButton
      className="attention-suggestion"
      placement={pinned ? "up" : "down"}
      disabled={disabled}
      menuLabel={t("attention.allowMore")}
      primary={{
        label: t("attention.allowSession"),
        title: label,
        ariaLabel: label,
        onClick: () => onAllow(first.suggestionId),
      }}
      items={rest.map((suggestion) => ({
        label: suggestionText(suggestion),
        ariaLabel: t("attention.allowSessionLabel", { text: suggestionText(suggestion) }),
        onClick: () => onAllow(suggestion.suggestionId),
      }))}
    />
  );
}

/**
 * Allow, Allow for the session, Deny at once, and "Explain…", which swaps the row for a message
 * field with Deny and Cancel (FB-23); the message goes to the agent with the deny.
 */
export function PermissionActions({
  suggestions,
  disabled,
  onAllow,
  onDeny,
  initialExplaining = false,
  pinned = false,
}: {
  pinned?: boolean;
  suggestions: readonly AttentionSuggestion[];
  disabled: boolean;
  onAllow: (suggestionId?: string) => void;
  onDeny: (message: string) => void;
  /** Starts with the message field open (render tests of the second state). */
  initialExplaining?: boolean;
}) {
  const [explaining, setExplaining] = useState(initialExplaining);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const explain = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);

  // Focus follows the swap: into the field when it opens, back to "Explain…" when it is cancelled.
  useEffect(() => {
    if (explaining) field.current?.focus();
    else if (cancelled.current) {
      cancelled.current = false;
      explain.current?.focus();
    }
  }, [explaining]);

  if (explaining) {
    return (
      <form
        className="attention-deny"
        aria-label={t("attention.denyFormLabel")}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!disabled) onDeny(message);
        }}
      >
        <input
          ref={field}
          type="text"
          value={message}
          maxLength={4000}
          placeholder={t("attention.denyPlaceholder")}
          aria-label={t("attention.denyPlaceholder")}
          disabled={disabled}
          onChange={(e) => setMessage(e.target.value)}
        />
        <button type="submit" disabled={disabled}>
          {t("attention.deny")}
        </button>
        <button
          type="button"
          onClick={() => {
            cancelled.current = true;
            setExplaining(false);
          }}
        >
          {t("attention.cancel")}
        </button>
      </form>
    );
  }
  return (
    <div className="attention-actions">
      <button type="button" disabled={disabled} onClick={() => onAllow()}>
        {t("attention.allow")}
      </button>
      <SessionAllow
        suggestions={suggestions}
        disabled={disabled}
        onAllow={onAllow}
        pinned={pinned}
      />
      <button type="button" disabled={disabled} onClick={() => onDeny("")}>
        {t("attention.deny")}
      </button>
      <button
        type="button"
        ref={explain}
        className="link-button"
        disabled={disabled}
        onClick={() => setExplaining(true)}
      >
        {t("attention.explain")}
      </button>
    </div>
  );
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
  /** `pinned`: the card above a conversation's composer, compact (FB-23); default `full`. */
  variant?: "full" | "pinned";
}

const ANSWER_AT_TEXT: Record<string, PlainKey> = {
  host: "attention.answerAt.host",
  phpstorm: "attention.answerAt.phpstorm",
  terminal: "attention.answerAt.terminal",
  background: "attention.answerAt.background",
};

/** Where the user can answer a request the hub cannot (an open enum: unknown as it is). */
function answerAtText(answerAt: string): string {
  return Object.hasOwn(ANSWER_AT_TEXT, answerAt)
    ? t(ANSWER_AT_TEXT[answerAt] as PlainKey)
    : answerAt;
}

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
    <form
      className="attention-question"
      onSubmit={submit}
      aria-label={t("attention.question.formLabel")}
    >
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
              <span className="muted small">{t("attention.question.other")}</span>{" "}
              <input
                type="text"
                value={pick?.other ?? ""}
                maxLength={4000}
                aria-label={t("attention.question.otherLabel", { question: question.question })}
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
          {t("attention.question.submit")}
        </button>
        <button type="button" disabled={disabled} onClick={onDecline}>
          {t("attention.question.decline")}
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
  variant = "full",
}: AttentionCardProps) {
  const pinned = variant === "pinned";
  const final = resolved ?? (summary.state === "open" ? null : summary);
  const answerable = final === null && summary.answerable;
  const disabled = !answerable || busy;

  return (
    <article
      className={`attention-card${pinned ? " pinned" : ""}${final ? " resolved" : ""}`}
      data-attention-id={summary.id}
      data-state={final?.state ?? summary.state}
      style={{ "--project-color": project?.color } as CSSProperties}
    >
      {!pinned && (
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
      )}
      <p className="attention-meta small">
        {pinned && <span className="chip">{kindLabel(summary.kind)}</span>}{" "}
        <span className="attention-tool">{summary.toolName}</span>
        {summary.agentId !== null && (
          <span className="attention-agent">
            {" "}
            · {t("attention.subagent", { id: summary.agentId })}
          </span>
        )}{" "}
        · {t("attention.waiting")}{" "}
        <time dateTime={summary.openedAt}>{relativeSince(summary.openedAt, now)}</time>
      </p>
      {final ? (
        <p className="attention-resolved" role="status">
          {resolvedText(final)}
        </p>
      ) : detail === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : (
        <>
          {detail.title !== null && (
            <p className="attention-description" title={pinned ? detail.title : undefined}>
              {detail.title}
            </p>
          )}
          {detail.description !== null && (
            <p className="attention-description" title={pinned ? detail.description : undefined}>
              {detail.description}
            </p>
          )}
          {summary.kind === "question" ? (
            <>
              {!summary.answerable && summary.answerAt !== null && (
                <p className="muted small attention-answer-at">
                  {t("attention.question.cannotAnswer", { where: answerAtText(summary.answerAt) })}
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
                  {t("attention.request.cannotAnswer", { where: answerAtText(summary.answerAt) })}
                </p>
              )}
              {/* The preview scrolls by itself, so it takes the keyboard and a name. */}
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable preview */}
              {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: names the scrollable preview */}
              <pre className="attention-input" tabIndex={0} aria-label={t("attention.inputLabel")}>
                {detail.inputText}
              </pre>
              {detail.cut && <p className="muted small">{t("attention.inputCut")}</p>}
              <PermissionActions
                // The plugin route takes no session-scope suggestions (story 3.4).
                pinned={pinned}
                suggestions={summary.channel === "route" ? [] : detail.suggestions}
                disabled={disabled}
                onAllow={onAllow}
                onDeny={onDeny}
              />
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
