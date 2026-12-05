/**
 * `GET /api/v1/sessions/:sessionId/watchdog` (E04 AD-67): the session's watchdog log, newest
 * first, read from `watchdog_events`. Metadata only: ids, kinds, states, times and codes.
 * 400 `bad_request` for a bad `limit` or `before`, 404 `session_not_found` for a session the
 * roster does not know. Same read auth as the conversation routes.
 */
import { ErrorCodes, type WatchdogLogPage } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { toLogEntry } from "../providers/claude/watchdog/log-entry.ts";
import { pageSessionEvents } from "../store/watchdog-events.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

const LogQuery = z.object({
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(500))
    .optional(),
  before: z.string().min(1).max(64).optional(),
});

export function registerWatchdogRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { sessionId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/sessions/:sessionId/watchdog",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<WatchdogLogPage> => {
      const query = LogQuery.safeParse(request.query ?? {});
      if (!query.success) {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid limit or before cursor.");
      }
      const { sessionId } = request.params;
      if (!ctx.roster.entry(sessionId)) {
        throw new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      const page = pageSessionEvents(ctx.db, sessionId, {
        limit: query.data.limit ?? 100,
        before: query.data.before,
      });
      if (page === "bad_cursor") {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid limit or before cursor.");
      }
      return { items: page.items.map(toLogEntry), nextBefore: page.nextBefore };
    },
  );
}
