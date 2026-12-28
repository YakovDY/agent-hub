import { z } from "zod";
import { AttentionSummary } from "./attention.ts";
import { Time } from "./common.ts";
import { CoreOs } from "./folders.ts";
import { Epoch } from "./meta.ts";
import { Project } from "./projects.ts";
import { ProviderInfo } from "./providers.ts";
import { Health, Session } from "./sessions.ts";
import { SubagentSummary } from "./watchdog.ts";

/**
 * `GET /api/v1/snapshot`: the full roster at `(epoch, seq)`, where `seq` is the last event
 * folded in. Clients open the event socket with `resume {epoch, seq}` afterwards (AD-31).
 */
export const Snapshot = z.object({
  epoch: Epoch,
  seq: z.number().int().min(0),
  generatedAt: Time,
  core: z.object({
    version: z.string(),
    startedAt: Time,
    reconciledAt: Time,
    /** FB-126: the computer's name (the user's, else the system's host name); older cores: absent. */
    deviceName: z.string().min(1).max(64).optional(),
    /** FB-126: true when the user set `deviceName`. */
    deviceNameCustom: z.boolean().optional(),
    /** FB-96: absent from an older core. */
    os: CoreOs.optional(),
    /** FB-83: `core_` + ULID, the same for the life of the database; absent from an older core. */
    coreId: z
      .string()
      .regex(/^core_[0-9A-HJKMNP-TV-Z]{26}$/)
      .optional(),
  }),
  health: Health,
  projects: z.array(Project),
  sessions: z.array(Session),
  /** Open attention requests, oldest first (E03, AD-51: summaries only). */
  attention: z.array(AttentionSummary),
  /** Every tracked subagent of sessions in the roster window (E04, AD-69). */
  subagents: z.array(SubagentSummary),
  /**
   * FB-49 (AD-111): the connected agent providers, for launch choice, labels and capability-driven
   * hiding. Absent from an older core: the web treats it as the single built-in provider. Usage
   * limits: `GET /api/v1/providers/{id}/usage`; launch candidates: `GET /api/v1/projects/{id}/launch`.
   */
  providers: z.array(ProviderInfo).optional(),
});
export type Snapshot = z.infer<typeof Snapshot>;
