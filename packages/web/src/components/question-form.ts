import type { AttentionQuestion } from "@agent-hub/contract";

/** What the user chose for one question: option labels and/or own ("Other") text. */
export interface QuestionPick {
  /** Chosen option labels (one for a single select). */
  labels: readonly string[];
  /** The "Other" free text; when non-blank it replaces the labels. */
  other: string;
}

/**
 * The `answers` of an `attention.answer` (AD-55): keyed by question text; a single select is
 * the label, a multi select the labels joined with ", " in option order, "Other" the trimmed
 * text. Null until every question has an answer.
 */
export function buildAnswers(
  questions: readonly AttentionQuestion[],
  picks: Readonly<Record<string, QuestionPick | undefined>>,
): Record<string, string> | null {
  if (questions.length === 0) return null;
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const pick = picks[question.question];
    const other = pick?.other.trim() ?? "";
    let value = "";
    if (other !== "") {
      value = other;
    } else if (pick) {
      const chosen = question.options
        .map((option) => option.label)
        .filter((label) => pick.labels.includes(label));
      value = question.multiSelect ? chosen.join(", ") : (chosen[0] ?? "");
    }
    if (value === "") return null;
    answers[question.question] = value;
  }
  return answers;
}
