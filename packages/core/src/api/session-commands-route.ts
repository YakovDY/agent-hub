/**
 * `GET /api/v1/sessions/:sessionId/commands` (FB-24): the slash commands and skills the
 * session offers, for the composer's autocomplete. Served from core memory (the session's own
 * host, or a short listing run at its cwd, see `providers/claude/commands`); never stored.
 * 404 `session_not_found` for a session the roster does not know. Same read auth as the
 * conversation routes; the list is private like conversation content, so it is never logged.
 */
import { ErrorCodes, type SessionCommands } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export function registerSessionCommandsRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { sessionId: string } }>(
    "/api/v1/sessions/:sessionId/commands",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<SessionCommands> => {
      const found = await ctx.commands.get(request.params.sessionId);
      if (found === null) throw new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
      return found;
    },
  );
}
