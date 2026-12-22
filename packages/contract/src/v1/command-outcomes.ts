/**
 * FB-83 R5: `POST /api/v1/command-outcomes`, what became of a command whose answer was lost.
 * A `core` device may ask only about its own commands (any other id is 404).
 */
import { z } from "zod";
import { CommandId } from "./common.ts";

export const CommandOutcomeQuery = z.object({ commandId: CommandId });
export type CommandOutcomeQuery = z.infer<typeof CommandOutcomeQuery>;

/**
 * `done`: the command's own HTTP answer, accepted or rejected. `running`: ask again later.
 * `unknown`: it may or may not have run. `never`: it did not run, and it never will: the core
 * closes the id, so the original request arriving late is 409 `command_closed`.
 */
export const CommandOutcomeResult = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("done"),
    httpStatus: z.number().int(),
    response: z.record(z.string(), z.unknown()),
  }),
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("unknown") }),
  z.object({ state: z.literal("never") }),
]);
export type CommandOutcomeResult = z.infer<typeof CommandOutcomeResult>;

/**
 * An id older than this (its ULID time) with no record is `unknown`, never `never`: the record
 * may be gone already (kept 24 h).
 */
export const COMMAND_NEVER_MAX_AGE_MS = 12 * 60 * 60_000;
