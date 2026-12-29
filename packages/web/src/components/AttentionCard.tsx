import {
  type AttentionDetail,
  type AttentionSuggestion,
  type AttentionSummary,
  type Project,
  type Session,
  visibleText,
} from "@agent-hub/contract";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";
import { blockedText, type ProjectMachine } from "../providers/machines.ts";
import { DropButton } from "./DropButton.tsx";
import { MachineLabel } from "./MachineLabel.tsx";
import { Markdown } from "./Markdown.tsx";
import {
  buildAnswers,
  claimAutoOpen,
  type QuestionPick,
  questionFirstLine,
} from "./question-form.ts";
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

/** `Permission` / `Question` (open enum: anything else is a request). */
export function kindLabel(kind: string): string {
  if (kind === "permission") return t("attention.kind.permission");
  if (kind === "question") return t("attention.kind.question");
  return t("attention.kind.other");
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
          spellCheck={true}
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
      <button type="button" className="btn-primary" disabled={disabled} onClick={() => onAllow()}>
        {t("attention.allow")}
      </button>
      <SessionAllow
        suggestions={suggestions}
        disabled={disabled}
        onAllow={onAllow}
        pinned={pinned}
      />
      <button type="button" className="btn-danger" disabled={disabled} onClick={() => onDeny("")}>
        {t("attention.deny")}
      </button>
      <button
        type="button"
        ref={explain}
        className="btn-ghost"
        disabled={disabled}
        onClick={() => setExplaining(true)}
      >
        {t("attention.explain")}
      </button>
      {/* What "(All)" grants, in words: a touch screen shows no tooltip. */}
      {suggestions[0] !== undefined && (
        <p className="attention-scope small">{suggestionText(suggestions[0])}</p>
      )}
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
  /** The session's provider (FB-49): its texts say where a request can be answered. */
  provider?: WebProvider;
  /** The agent's name, set only while several agents are on (`agentNameShown`): a quiet tag. */
  agentName?: string | undefined;
  /** FB-83: the computer the project is on. */
  machine?: ProjectMachine | null;
  /** FB-83: that computer cannot be reached, so the request cannot be answered now. */
  blocked?: boolean;
  /** FB-83: a computer's request whose text could not be read; "try again" reads it anew. */
  onRetry?: (() => void) | undefined;
}

const ANSWER_AT_TEXT: Record<string, PlainKey> = {
  host: "attention.answerAt.host",
  terminal: "attention.answerAt.terminal",
  background: "attention.answerAt.background",
};

/**
 * Where the user can answer a request the hub cannot (an open enum): the provider's
 * `answer_at.<where>`, then the generic table, then the code as it is (a program's name).
 */
function answerAtText(
  answerAt: string,
  provider: WebProvider,
  answerAtCode?: string | null,
): string {
  if (answerAtCode) {
    const coded = providerText(provider, answerAtCode);
    if (coded !== null) return coded;
  }
  const own = providerText(provider, `answer_at.${answerAt}`);
  if (own !== null) return own;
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
  dialog = false,
}: {
  id: string;
  detail: AttentionDetail;
  disabled: boolean;
  onAnswer: (answers: Record<string, string>) => void;
  onDecline: () => void;
  /** FB-40: inside the question dialog: Markdown question text, a scrolling body, fixed buttons. */
  dialog?: boolean;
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
      <div className={dialog ? "question-scroll" : undefined}>
        {detail.questions.map((question, index) => {
          const name = `${id}-q${index}`;
          const pick = picks[question.question];
          const textId = `${id}-t${index}`;
          return (
            <fieldset
              key={question.question}
              className="question-fieldset"
              disabled={disabled}
              aria-labelledby={dialog ? textId : undefined}
            >
              {dialog ? (
                <>
                  {question.header !== null && (
                    <span className="chip">{visibleText(question.header)}</span>
                  )}
                  <div id={textId} className="question-text question-markdown">
                    <Markdown text={visibleText(question.question)} breaks />
                  </div>
                </>
              ) : (
                <legend>
                  {question.header !== null && (
                    <span className="chip">{visibleText(question.header)}</span>
                  )}{" "}
                  <span className="question-text">{visibleText(question.question)}</span>
                </legend>
              )}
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
                  <span className="question-label">{visibleText(option.label)}</span>
                  {option.description !== null && (
                    <span className="muted small"> — {visibleText(option.description)}</span>
                  )}
                </label>
              ))}
              <label className="question-option">
                <span className="muted small">{t("attention.question.other")}</span>{" "}
                <input
                  type="text"
                  spellCheck={true}
                  value={pick?.other ?? ""}
                  maxLength={4000}
                  aria-label={t("attention.question.otherLabel", {
                    question: visibleText(question.question),
                  })}
                  onChange={(e) =>
                    update(question.question, (p) => ({ ...p, other: e.target.value }))
                  }
                />
              </label>
            </fieldset>
          );
        })}
      </div>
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

/** Question ids whose dialog already opened by itself (FB-40): once per request. */
const autoOpened = new Set<string>();

/**
 * FB-40: a question in the pinned card is one compact line and "Відкрити"; the dialog (a native
 * modal `<dialog>`: focus trap, Esc) holds the full text, the options and the same actions.
 * It opens by itself once when the request first shows. Esc closes it and leaves the question
 * pending; focus returns to "Відкрити".
 */
export function PinnedQuestion({
  id,
  detail,
  disabled,
  answerable,
  error,
  onAnswer,
  onDecline,
}: {
  id: string;
  detail: AttentionDetail;
  disabled: boolean;
  answerable: boolean;
  error: string | null;
  onAnswer: (answers: Record<string, string>) => void;
  onDecline: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const titleId = `${id}-dialog-title`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: claimed once per request id
  useEffect(() => {
    if (answerable && claimAutoOpen(autoOpened, id)) setOpen(true);
  }, [id]);

  useEffect(() => {
    const node = dialog.current;
    if (node === null || typeof node.showModal !== "function") return;
    if (open && !node.open) node.showModal();
    else if (!open && node.open) node.close();
  }, [open]);

  return (
    <>
      <p className="question-compact">
        <span className="question-compact-text">
          {t("attention.question.compact", {
            line: visibleText(questionFirstLine(detail.questions)),
          })}
        </span>
        <button type="button" ref={opener} onClick={() => setOpen(true)}>
          {t("attention.question.open")}
        </button>
      </p>
      <dialog
        ref={dialog}
        className="question-dialog"
        aria-labelledby={titleId}
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
      >
        <h2 id={titleId} className="question-dialog-title">
          {t("attention.question.dialogTitle")}
        </h2>
        {detail.description !== null && <p className="muted small">{detail.description}</p>}
        <QuestionForm
          id={id}
          detail={detail}
          disabled={disabled}
          onAnswer={onAnswer}
          onDecline={onDecline}
          dialog
        />
        {open && error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}
      </dialog>
    </>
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
  provider = LEGACY_PROVIDER,
  agentName,
  machine = null,
  blocked = false,
  onRetry,
}: AttentionCardProps) {
  const pinned = variant === "pinned";
  const final = resolved ?? (summary.state === "open" ? null : summary);
  const answerable = final === null && summary.answerable && !blocked;
  const disabled = !answerable || busy;

  const agentTag =
    agentName !== undefined && agentName !== "" ? (
      <span className="tag agent-tag">{agentName}</span>
    ) : null;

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
            {machine !== null && (
              <span className="muted small">
                <MachineLabel machine={machine} />
              </span>
            )}
          </span>
          {agentTag}
          <span className="chip">{kindLabel(summary.kind)}</span>
        </header>
      )}
      <p className="attention-meta small">
        {pinned && <span className="chip">{kindLabel(summary.kind)}</span>}{" "}
        {pinned && agentTag && <>{agentTag} </>}
        <span className="attention-tool">{visibleText(summary.toolName)}</span>
        {summary.agentId !== null && (
          <span className="attention-agent">
            {" "}
            · {t("attention.subagent", { id: summary.agentId })}
          </span>
        )}{" "}
        · {t("attention.waiting")}{" "}
        <time dateTime={summary.openedAt}>{relativeSince(summary.openedAt, now)}</time>
      </p>
      {!final && blocked && machine !== null && (
        <p className="attention-blocked small" role="status">
          {blockedText(machine)}
        </p>
      )}
      {final ? (
        <p className="attention-resolved" role="status">
          {resolvedText(final)}
        </p>
      ) : detail === null ? (
        blocked || onRetry ? null : (
          <p className="muted">{t("common.loading")}</p>
        )
      ) : (
        <>
          {detail.title !== null && !(pinned && summary.kind === "question") && (
            <p className="attention-description" title={pinned ? detail.title : undefined}>
              {detail.title}
            </p>
          )}
          {detail.description !== null && !(pinned && summary.kind === "question") && (
            <p className="attention-description" title={pinned ? detail.description : undefined}>
              {detail.description}
            </p>
          )}
          {summary.kind === "question" ? (
            <>
              {!summary.answerable && !blocked && summary.answerAt !== null && (
                <p className="muted small attention-answer-at">
                  {t("attention.question.cannotAnswer", {
                    where: answerAtText(summary.answerAt, provider, summary.answerAtCode),
                  })}
                </p>
              )}
              {pinned ? (
                <PinnedQuestion
                  id={summary.id}
                  detail={detail}
                  disabled={disabled}
                  answerable={answerable}
                  error={error}
                  onAnswer={onAnswer}
                  onDecline={() => onDeny("")}
                />
              ) : (
                <QuestionForm
                  id={summary.id}
                  detail={detail}
                  disabled={disabled}
                  onAnswer={onAnswer}
                  onDecline={() => onDeny("")}
                />
              )}
            </>
          ) : (
            <>
              {!summary.answerable && !blocked && summary.answerAt !== null && (
                <p className="muted small attention-answer-at">
                  {t("attention.request.cannotAnswer", {
                    where: answerAtText(summary.answerAt, provider, summary.answerAtCode),
                  })}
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
      {/* Under the words it answers. */}
      {!final && detail === null && !blocked && onRetry && (
        <p>
          <button type="button" className="btn-ghost" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </p>
      )}
    </article>
  );
}
