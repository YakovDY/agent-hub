import { ErrorCodes, type WeeklyMetrics } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/**
 * `GET /api/v1/metrics/weekly?week=YYYY-Www` (R10–R12, AD-33): freshness, waits, load and
 * reconcile timings for one ISO week in UTC; the current week when `week` is absent. A
 * malformed or out-of-range week is 400 `bad_request`; other query keys are ignored.
 */
export function registerMetricsRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Querystring: Record<string, unknown> }>(
    "/api/v1/metrics/weekly",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<WeeklyMetrics> => {
      const raw = request.query?.week;
      if (raw !== undefined && typeof raw !== "string") {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid week; use YYYY-Www.");
      }
      const weekly = ctx.metrics.weekly(raw, ctx.auth.now());
      if (weekly === "bad_week") {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid week; use YYYY-Www.");
      }
      return weekly;
    },
  );
}
