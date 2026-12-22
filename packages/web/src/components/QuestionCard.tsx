import {
  type ConversationItem,
  type ConversationQuestionAsk,
  type ResolvedQuestion,
  resolveQuestion,
} from "@agent-hub/contract";
import { type PlainKey, t } from "../i18n/uk.ts";
import type { QuestionOutcome } from "../state/conversation-groups.ts";

type CardState = "waiting" | "answered" | "declined" | "stale";

const CHIP_TEXT = {
  waiting: "conversation.question.waiting",
  answered: "conversation.question.answered",
  declined: "conversation.question.declined",
  stale: "conversation.question.stale",
  more: "conversation.question.more",
  noResponse: "conversation.question.noResponse",
} as const satisfies Record<CardState | "more" | "noResponse", PlainKey>;

/**
 * FB-85: a question the agent asked and its answer, one compact card. The question and the chosen
 * answer show in full; the other options (with their descriptions) only on demand. Used by the
 * desktop conversation and the phone's, which share the conversation view.
 */
export function QuestionCard({
  item,
  outcome,
  stale = false,
  time,
}: {
  item: ConversationItem;
  /** How the call ended, when a result item (or a plain result) is held. */
  outcome: QuestionOutcome | undefined;
  /** No result, and the conversation has moved on (or the session is not live). */
  stale?: boolean;
  time: React.ReactNode;
}) {
  const q = item.question;
  if (q === undefined) return null;
  const state: CardState =
    outcome?.state ?? (q.state === "waiting" ? (stale ? "stale" : "waiting") : q.state);
  const answers = outcome?.answers ?? q.answers;
  const answeredAt = outcome?.answeredAt ?? q.answeredAt ?? null;
  const note = outcome?.note ?? q.note;
  const mode = outcome?.mode ?? q.mode;
  const cut = item.cut || outcome?.cut === true;
  // A result with no call in the read: the answers alone, without options.
  const asks: ConversationQuestionAsk[] =
    q.questions.length > 0
      ? q.questions
      : answers.map((a) => ({ question: a.question, header: "", multiSelect: false, options: [] }));
  const resolved = resolveQuestion(asks, answers, state === "answered" ? "answered" : "waiting");
  const chip = mode === "no_response" ? "noResponse" : mode === "more_questions" ? "more" : state;
  const chipClass = mode === "no_response" ? "declined" : state;
  return (
    <div className={`item item-question question-${state}`} data-state={state}>
      <div className="item-head">
        <strong>{t("conversation.question")}</strong>{" "}
        <span className={`state-chip question-chip-${chipClass}`}>
          {t(Object.hasOwn(CHIP_TEXT, chip) ? CHIP_TEXT[chip] : "state.other")}
        </span>{" "}
        {time}
        {cut && <span className="tag">{t("conversation.cut")}</span>}
        {(answeredAt === "hub" || answeredAt === "elsewhere") && state === "answered" && (
          <span className="muted small"> · {t(`conversation.question.at.${answeredAt}`)}</span>
        )}
      </div>
      <ol className="question-list">
        {resolved.map((r) => (
          <li key={r.ask.question} className="question-entry">
            <QuestionEntry
              resolved={r}
              state={state}
              missing={state === "answered" && answers.length > 0}
            />
          </li>
        ))}
      </ol>
      {note !== undefined && note !== "" && (
        <p className={mode === "no_response" ? "muted small question-note" : "question-answer"}>
          {mode === "more_questions" && (
            <span className="muted small">{t("conversation.question.wrote")}: </span>
          )}
          {mode === "no_response" || mode === "more_questions" ? (
            note
          ) : (
            <span className="question-chosen question-other">
              <span className="muted small">{t("conversation.question.reply")}: </span>
              {note}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function QuestionEntry({
  resolved,
  state,
  missing,
}: {
  resolved: ResolvedQuestion;
  state: CardState;
  /** The card is answered but this question has no answer in it (the user left it out). */
  missing: boolean;
}) {
  const { ask, chosen, other, answered, notes, skipped } = resolved;
  return (
    <>
      <p className="question-text">
        {ask.header !== "" && <span className="tag question-header">{ask.header}</span>}{" "}
        {ask.question}
      </p>
      {(chosen.length > 0 || other !== null || notes !== null) && (
        <p className="question-answer">
          {chosen.map((label) => (
            <span key={label} className="question-chosen">
              {label}
            </span>
          ))}
          {other !== null && (
            <span className="question-chosen question-other">
              <span className="muted small">{t("conversation.question.other")}: </span>
              {other}
            </span>
          )}
          {notes !== null && (
            <span className="question-chosen question-other">
              <span className="muted small">{t("conversation.question.notes")}: </span>
              {notes}
            </span>
          )}
        </p>
      )}
      {skipped && <p className="muted small question-none">{t("conversation.question.skipped")}</p>}
      {!answered && !skipped && notes === null && missing && (
        <p className="muted small question-none">{t("conversation.question.unanswered")}</p>
      )}
      {state === "declined" && (
        <p className="muted small question-none">{t("conversation.question.noAnswer")}</p>
      )}
      {state === "stale" && (
        <p className="muted small question-none">{t("conversation.question.staleNote")}</p>
      )}
      {ask.options.length > 0 && (
        <details className="question-options">
          <summary className="muted small">
            {t("conversation.question.options", { n: ask.options.length })}
            {ask.multiSelect ? ` · ${t("conversation.question.multi")}` : ""}
          </summary>
          <ul>
            {ask.options.map((option) => (
              <li
                key={option.label}
                className={chosen.includes(option.label) ? "question-picked" : undefined}
              >
                <span>{option.label}</span>
                {option.description !== "" && (
                  <span className="muted small"> — {option.description}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
