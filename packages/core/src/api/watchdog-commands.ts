/**
 * E04 story 3 command (AD-66): `subagents.askStatus`, the manual status ask. Asynchronous and
 * idempotent by `commandId` (`registerAsyncCommand`, so it needs a paired-device token). The
 * watchdog decides and sends; this only maps its outcome to the command answer. Nothing here
 * logs or stores the ask text or any reply. `subagents.markFalseAlarm` (story 4.4, AD-67) marks
 * a flagged episode false or undoes it, idempotent per episode and value.
 */
import { CommandNames, SubagentsAskStatus, SubagentsMarkFalseAlarm } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { accepted, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";
import { outcomeOf } from "./steer-commands.ts";

export function registerWatchdogCommands(app: FastifyInstance, ctx: ApiContext): void {
  registerAsyncCommand(app, ctx, {
    name: CommandNames.subagentsAskStatus,
    schema: SubagentsAskStatus,
    async run(body) {
      const result = await ctx.watchdog.askStatus(body.sessionId, body.agentId);
      return outcomeOf(body.commandId, result);
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.subagentsMarkFalseAlarm,
    schema: SubagentsMarkFalseAlarm,
    async run(body) {
      const result = await ctx.watchdog.markFalseAlarm(
        body.sessionId,
        body.agentId,
        body.episodeId,
        body.falseAlarm,
      );
      if (result.ok) {
        return accepted(body.commandId, {
          episodeId: result.episodeId,
          falseAlarm: result.falseAlarm,
        });
      }
      const message =
        result.message ??
        (result.status === 404
          ? "Unknown subagent."
          : result.status === 409
            ? "That episode was never flagged."
            : "The watchdog could not read its log.");
      return rejected(body.commandId, result.status, result.code, message);
    },
  });
}
