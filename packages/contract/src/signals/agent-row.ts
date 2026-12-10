/**
 * `claude agents --json` rows (AD-25 `AgentRow`), shared by the core's poller and the CLI's
 * doctor (AD-35: the schema is part of the drift baseline). Not an API v1 shape: it is not in
 * `v1Schemas` and `schema/v1.json`.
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

/** Keys a row must hold (doctor: a missing one is drift). */
export const AGENT_ROW_REQUIRED_KEYS: readonly string[] = Object.freeze([
  "cwd",
  "kind",
  "startedAt",
]);

/** Every key the schema names (doctor: any other key is a warning). */
export const AGENT_ROW_KNOWN_KEYS: readonly string[] = Object.freeze(Object.keys(AgentRow.shape));

/** Enum values the hub maps (doctor: any other value is a warning). */
export const AGENT_ROW_KNOWN_VALUES: Readonly<Record<"kind" | "status", readonly string[]>> =
  Object.freeze({
    kind: Object.freeze(["interactive", "background"]),
    status: Object.freeze(["busy", "waiting", "idle"]),
  });
