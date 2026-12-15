import { z } from "zod";
import { Time } from "./common.ts";

/**
 * FB-68 (additive): the models and effort levels a project's agent offers, for the launch form's
 * pickers. Read by the core from Claude Code itself at the project's root (never from a project
 * file); provider-neutral so a provider plugin (FB-49) can serve the same shape.
 */

export const EffortLevel = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type EffortLevel = z.infer<typeof EffortLevel>;

export const ProjectModel = z.object({
  /** What the launch command's `model` takes (an alias or a model id). */
  value: z.string().min(1),
  displayName: z.string(),
  description: z.string().optional(),
  /** True for the model the project's own settings resolve to (at most one). */
  isDefault: z.boolean(),
  /** Effort levels this model accepts; empty = the model has no effort setting. */
  effortLevels: z.array(EffortLevel),
});
export type ProjectModel = z.infer<typeof ProjectModel>;

/**
 * `GET /api/v1/projects/{projectId}/models`. FB-49: `?provider=<id>` picks the agent (absent = the single
 * launch candidate); a provider without the `models` capability is 422 `unsupported`. `none`: the list could not be read (clients fall
 * back to a free-text model field); `listing`: a fresh run; `cache`: an earlier run at the same root.
 */
export const ProjectModels = z.object({
  source: z.enum(["listing", "cache", "none"]),
  fetchedAt: Time.nullable(),
  models: z.array(ProjectModel),
  /** The effort Claude Code applies by default for the default model; null when none. */
  defaultEffort: EffortLevel.nullable(),
});
export type ProjectModels = z.infer<typeof ProjectModels>;
