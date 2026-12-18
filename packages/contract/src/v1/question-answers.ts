import type {
  ConversationQuestion,
  ConversationQuestionAnswer,
  ConversationQuestionAsk,
} from "./steer.ts";

/**
 * FB-85: one question of a card as a client shows it. `chosen` are the options (labels) the
 * answer names; `other` is the user's own text when the answer is not made of the question's
 * labels ("Other"); `answer` is the raw text the agent received. `answered` is false while no
 * answer is known.
 */
export interface ResolvedQuestion {
  ask: ConversationQuestionAsk;
  answered: boolean;
  chosen: string[];
  other: string | null;
  answer: string | null;
  /** The user's notes on the question (their own text). */
  notes: string | null;
  skipped: boolean;
}

/**
 * The labels a multi-select answer starts with (longest label first), and the rest: the user's own
 * text when some part of the answer is not a label.
 */
function splitByLabels(
  answer: string,
  labels: readonly string[],
): { chosen: string[]; rest: string } {
  // Claude Code JSON-quotes a label that contains ", " or a double quote, so match both forms.
  const forms = labels
    .flatMap((label) => {
      const quoted = JSON.stringify(label);
      return quoted === label
        ? [{ form: label, label }]
        : [
            { form: label, label },
            { form: quoted, label },
          ];
    })
    .sort((a, b) => b.form.length - a.form.length);
  const chosen: string[] = [];
  let rest = answer;
  while (rest.length > 0) {
    // Claude Code joins the labels with ", " (an array answer, templated, with ",").
    const hit = forms.find(
      (f) =>
        rest === f.form || (rest.startsWith(f.form) && /^,\s?/.test(rest.slice(f.form.length))),
    );
    if (hit === undefined) break;
    chosen.push(hit.label);
    rest = rest === hit.form ? "" : rest.slice(hit.form.length).replace(/^,\s?/, "");
  }
  return { chosen, rest };
}

/**
 * The answers of a `question` card (the call's item and, when it arrived, the result's item)
 * matched to its questions by the question text. An answer that is not made of the question's
 * labels (one label, or labels joined by ", " for a multi-select question) is the user's own
 * text.
 */
export function resolveQuestion(
  asks: readonly ConversationQuestionAsk[],
  answers: readonly ConversationQuestionAnswer[],
  state: ConversationQuestion["state"],
): ResolvedQuestion[] {
  return asks.map((ask) => {
    const found =
      state === "answered" ? answers.find((a) => a.question === ask.question) : undefined;
    const none: ResolvedQuestion = {
      ask,
      answered: false,
      chosen: [],
      other: null,
      answer: null,
      notes: null,
      skipped: false,
    };
    if (found === undefined) return none;
    const notes = found.notes ?? null;
    const skipped = found.skipped === true;
    const base = { ...none, answered: !skipped, answer: found.answer, notes, skipped };
    if (found.answer === "") return base;
    const labels = ask.options.map((o) => o.label);
    const whole = labels.find((l) => l === found.answer);
    if (whole !== undefined) return { ...base, chosen: [whole] };
    if (ask.multiSelect) {
      const { chosen, rest } = splitByLabels(found.answer, labels);
      if (chosen.length > 0) return { ...base, chosen, other: rest === "" ? null : rest };
    }
    return { ...base, other: found.answer };
  });
}
