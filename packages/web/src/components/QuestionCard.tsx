import {
  type ConversationItem,
  type ConversationQuestionAsk,
  type ResolvedQuestion,
  resolveQuestion,
} from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import type { QuestionOutcome } from "../state/conversation-groups.ts";

/**
 * FB-85: a question the agent asked and its answer, one compact card. The question and the chosen
 * answer show in full; the other options (with their descriptions) only on demand. Used by the
 * desktop conversation and the phone's, which share the conversation view.
 */
export function QuestionCard({
  item,
  outcome,
  time,
}: {
  item: ConversationItem;
  /** How the call ended, when a result item (or a plain result) is held. */
  outcome: QuestionOutcome | undefined;
  time: React.ReactNode;
}) {
  const q = item.question;
  if (q === undefined) return null;
  const state = outcome?.state ?? (q.state === "waiting" ? "waiting" : q.state);
  const answers = outcome?.answers ?? q.answers;
  const answeredAt = outcome?.answeredAt ?? q.answeredAt ?? null;
  // A result with no call in the read: the answers alone, without options.
  const asks: ConversationQuestionAsk[] =
    q.questions.length > 0
      ? q.questions
      : answers.map((a) => ({ question: a.question, header: "", multiSelect: false, options: [] }));
  const resolved = resolveQuestion(asks, answers, state === "answered" ? "answered" : "waiting");
  return (
    <div className={`item item-question question-${state}`} data-state={state}>
      <div className="item-head">
        <strong>{t("conversation.question")}</strong>{" "}
        <span className={`state-chip question-chip-${state}`}>
          {t(`conversation.question.${state}`)}
        </span>{" "}
        {time}
        {answeredAt !== null && state === "answered" && (
          <span className="muted small"> · {t(`conversation.question.at.${answeredAt}`)}</span>
        )}
      </div>
      <ol className="question-list">
        {resolved.map((r) => (
          <li key={r.ask.question} className="question-entry">
            <QuestionEntry resolved={r} state={state} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function QuestionEntry({
  resolved,
  state,
}: {
  resolved: ResolvedQuestion;
  state: "waiting" | "answered" | "declined";
}) {
  const { ask, chosen, other, answered } = resolved;
  return (
    <>
      <p className="question-text">
        {ask.header !== "" && <span className="tag question-header">{ask.header}</span>}{" "}
        {ask.question}
      </p>
      {answered ? (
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
        </p>
      ) : (
        state === "declined" && (
          <p className="muted small question-none">{t("conversation.question.noAnswer")}</p>
        )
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
