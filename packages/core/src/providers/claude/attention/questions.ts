/**
 * AskUserQuestion answer building (AD-55): parses the tool input into the question list the
 * client shows, checks a hub answer against it and builds the `updatedInput` the channels send.
 * The hub adds only `answers` to the input (AD-54). Question text is content (AD-18): nothing
 * here logs or keeps it.
 */
import type { AttentionQuestion } from "@agent-hub/contract";

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Questions of an `AskUserQuestion` input; malformed entries are skipped. */
export function parseQuestions(input: Record<string, unknown>): AttentionQuestion[] {
  const raw = input.questions;
  if (!Array.isArray(raw)) return [];
  const out: AttentionQuestion[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const q = entry as Record<string, unknown>;
    const question = str(q.question);
    if (question === null || question.length === 0) continue;
    const options: AttentionQuestion["options"] = [];
    if (Array.isArray(q.options)) {
      for (const o of q.options) {
        if (typeof o !== "object" || o === null) continue;
        const rec = o as Record<string, unknown>;
        const label = str(rec.label);
        if (label === null) continue;
        options.push({ label, description: str(rec.description) });
      }
    }
    out.push({
      question,
      header: str(q.header),
      multiSelect: q.multiSelect === true,
      options,
    });
  }
  return out;
}

/** Every question text is a key, no other key, every value non-empty text. */
export function checkAnswers(questions: AttentionQuestion[], answers: unknown): "ok" | "invalid" {
  if (questions.length === 0) return "invalid";
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return "invalid";
  const record = answers as Record<string, unknown>;
  const wanted = new Set(questions.map((q) => q.question));
  const keys = Object.keys(record);
  if (keys.length !== wanted.size) return "invalid";
  for (const key of keys) {
    if (!wanted.has(key)) return "invalid";
    const value = record[key];
    if (typeof value !== "string" || value.trim().length === 0) return "invalid";
  }
  return "ok";
}

/** The input sent back with the user's answers (the only edit the hub ever makes). */
export function answeredInput(
  input: Record<string, unknown>,
  answers: Record<string, string>,
): Record<string, unknown> {
  return { ...input, answers };
}
