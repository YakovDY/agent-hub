/**
 * `claude agents --json` rows (AD-25 `AgentRow`). The output lists every session on the Mac,
 * so parsed rows stay in memory: the roster drops the ones outside the registered roots in the
 * same tick, and nothing here logs, stores or records a row.
 */
import { z } from "zod";

/**
 * One row. `cwd`, `kind`, `startedAt` are required; the rest is optional (`waitingFor` appears
 * only while waiting; `id` and `state` only on background rows). Unknown keys are kept in
 * memory only, for doctor's census (story 1.11).
 */
export const AgentRow = z.looseObject({
  cwd: z.string().min(1),
  kind: z.string(),
  /** Epoch ms, within the Date range (a row outside it is dropped as invalid). */
  startedAt: z.number().int().min(0).max(8.64e15),
  pid: z.number().int().nullish(),
  sessionId: z.string().min(1).nullish(),
  name: z.string().nullish(),
  status: z.string().nullish(),
  waitingFor: z.string().nullish(),
  /** Short id of a `--bg` session. */
  id: z.string().nullish(),
  /** Background state: working|blocked|done|failed|stopped (open). */
  state: z.string().nullish(),
});
export type AgentRow = z.infer<typeof AgentRow>;

export type ParseFailure = "bad_json" | "not_array";

export type ParsedAgents =
  | { ok: true; rows: AgentRow[]; droppedRows: number }
  | { ok: false; reason: ParseFailure };

/**
 * Parses the whole stdout. Invalid JSON or a non-array top level fails the poll; a single row
 * that does not match `AgentRow` is dropped and counted.
 */
export function parseAgentsJson(stdout: string): ParsedAgents {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  if (!Array.isArray(raw)) return { ok: false, reason: "not_array" };
  const rows: AgentRow[] = [];
  let droppedRows = 0;
  for (const item of raw) {
    const parsed = AgentRow.safeParse(item);
    if (parsed.success) rows.push(parsed.data);
    else droppedRows += 1;
  }
  return { ok: true, rows, droppedRows };
}
