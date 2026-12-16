import type { AttentionQuestion } from "@agent-hub/contract";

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
