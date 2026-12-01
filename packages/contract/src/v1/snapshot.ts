import { z } from "zod";
import { Time } from "./common.ts";
import { Epoch } from "./meta.ts";
import { Project } from "./projects.ts";
import { Health, Session } from "./sessions.ts";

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
  }),
  health: Health,
  projects: z.array(Project),
  sessions: z.array(Session),
});
export type Snapshot = z.infer<typeof Snapshot>;
