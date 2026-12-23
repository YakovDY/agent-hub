import { z } from "zod";
import { Time } from "./common.ts";

/**
 * FB-64: the hub's own update. `off`: this core runs from a checkout (updated by hand).
 * `current`: the last check found nothing newer. `cannot_check`: the last checks failed; never
 * shown as up to date. `ready`: downloaded and checked, waits for the user. `waiting`: asked for,
 * starts when nothing is held (`reason`). `rolled_back`: the new version did not start and the old
 * one runs again. Open enum: a client shows an unknown value as `current` without a time.
 */
export const UpdateState = z.enum([
  "off",
  "unknown",
  "current",
  "cannot_check",
  "checking",
  "downloading",
  "ready",
  "waiting",
  "installing",
  "failed",
  "rolled_back",
]);
export type UpdateState = z.infer<typeof UpdateState>;

/** The newer version that was found. */
export const UpdateOffer = z.object({
  version: z.string(),
  createdAt: Time,
  notes: z.string().nullable(),
  /**
   * It changes what the install wrote outside the hub (hooks, MCP entry, service, permissions):
   * `updates.install` then needs `acceptSettings: true` after the user saw `settingsPlan`.
   */
  settingsChanged: z.boolean(),
  /** What `agent-hub install` of the new version would write; null when nothing changes or unknown. */
  settingsPlan: z.string().nullable(),
});
export type UpdateOffer = z.infer<typeof UpdateOffer>;

/** `GET /api/v1/updates` and the event `updates.changed`. */
export const UpdateStatus = z.object({
  state: UpdateState,
  /** The version this core runs. */
  version: z.string(),
  /** The last check that got an answer; null when there was none. */
  checkedAt: Time.nullable(),
  offer: UpdateOffer.nullable(),
  /**
   * `waiting`: `approval` or `launch`. `failed`, `cannot_check`, `rolled_back`: a code. The codes
   * are listed once in `UPDATE_REASONS` of `@agent-hub/platform/update-file` (what a download,
   * the store steps and the run write: `network`, `not_found`, `signature`, `hash`, `space`,
   * `migration`, `stop`, `settings`, `start`, `health`, `unstable`, `providers`, `interrupted`,
   * `return`, …) and `CORE_UPDATE_REASONS` of the core's update service (`run`, …). A client
   * shows an unknown code as such.
   */
  reason: z.string().nullable(),
  /** `rolled_back`: the version that did not start. */
  failedVersion: z.string().nullable(),
  /** The version `updates.rollback` would go back to; null when there is none. */
  previous: z
    .object({
      version: z.string(),
      /** Going back restores an older database. */ losesData: z.boolean(),
      /** Going back changes what the install wrote outside the hub (needs `acceptSettings`). */
      settingsChanged: z.boolean().optional(),
    })
    .nullable(),
  /**
   * FB-107, additive: the last run put an older database back without being able to compare it
   * with the newer one. Devices removed or limited since that copy may have their access again,
   * so the client asks the user to look through the device list. Absent otherwise.
   */
  devicesUnchecked: z.boolean().optional(),
  /**
   * FB-108, additive: a downloaded version installs itself while nobody uses the hub
   * (`updates.configure`). Absent from a checkout and from an older core.
   */
  autoInstall: z.boolean().optional(),
  /**
   * FB-108, additive: true when the switch is on and the `ready` version still waits for a click
   * (its last run failed or was returned from). Absent otherwise; a version that changes
   * settings says so itself (`offer.settingsChanged`).
   */
  autoBlocked: z.boolean().optional(),
  /** FB-108, additive: the update that brought the running version, when the last run was one. */
  lastInstalled: z.object({ from: z.string(), to: z.string(), at: Time }).optional(),
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;
export const UpdatesChangedData = z.object({ updates: UpdateStatus });
export type UpdatesChangedData = z.infer<typeof UpdatesChangedData>;
