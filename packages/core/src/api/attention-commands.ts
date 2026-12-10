/**
 * `attention.answer` (E03 story 1, AD-50, AD-54): asynchronous and idempotent by `commandId`
 * like the steer commands. Of the body only its hash is stored (`commands.body_hash`); the
 * stored response is the resolved summary, so a deny message reaches the agent and nothing
 * else (AD-18).
 */
import { AttentionAnswer, CommandNames } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { accepted, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";

export function registerAttentionCommands(app: FastifyInstance, ctx: ApiContext): void {
  registerAsyncCommand(app, ctx, {
    name: CommandNames.attentionAnswer,
    schema: AttentionAnswer,
    async run(body, call) {
      const outcome = await ctx.attention.answer({
        attentionId: body.attentionId,
        behavior: body.behavior,
        message: body.message,
        suggestionId: body.suggestionId,
        answers: body.answers,
        deviceId: call.deviceId,
      });
      if (outcome.ok) return accepted(body.commandId, { attention: outcome.summary });
      return rejected(
        body.commandId,
        outcome.status,
        outcome.code,
        outcome.message,
        outcome.details,
      );
    },
  });
}
