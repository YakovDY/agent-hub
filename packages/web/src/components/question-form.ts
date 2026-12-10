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

/** The first non-blank line of the first question, Markdown marks trimmed: the pinned card's preview. */
export function questionFirstLine(questions: readonly AttentionQuestion[]): string {
  const text = questions[0]?.question ?? "";
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(/[*`]/g, "")
      .replace(/^[\s#>-]+/, "")
      .trim();
    if (line !== "") return line;
  }
  return "";
}

/**
 * FB-40: the question dialog opens by itself once per request. `seen` holds the ids already
 * offered in this page's lifetime; true only the first time an id is claimed.
 */
export function claimAutoOpen(seen: Set<string>, attentionId: string): boolean {
  if (seen.has(attentionId)) return false;
  seen.add(attentionId);
  return true;
}
