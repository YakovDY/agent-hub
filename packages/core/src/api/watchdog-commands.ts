/**
 * E04 story 3 command (AD-66): `subagents.askStatus`, the manual status ask. Asynchronous and
 * idempotent by `commandId` (`registerAsyncCommand`, so it needs a paired-device token). The
 * watchdog decides and sends; this only maps its outcome to the command answer. Nothing here
 * logs or stores the ask text or any reply.
 */
import { CommandNames, SubagentsAskStatus } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { registerAsyncCommand } from "./commands.ts";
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
}
