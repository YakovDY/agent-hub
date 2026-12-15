import { ErrorCodes, type TrendMetrics, type WeeklyMetrics } from "@agent-hub/contract";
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

  /** `GET /api/v1/metrics/trend?weeks=8` (FB-74): 1…52 weeks, default 8; else 400 `bad_request`. */
  app.get<{ Querystring: Record<string, unknown> }>(
    "/api/v1/metrics/trend",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<TrendMetrics> => {
      const raw = request.query?.weeks;
      let weeks = 8;
      if (raw !== undefined) {
        weeks = typeof raw === "string" && /^[0-9]{1,2}$/.test(raw) ? Number(raw) : 0;
        if (weeks < 1 || weeks > 52) {
          throw new ApiError(400, ErrorCodes.badRequest, "Invalid weeks; use 1 to 52.");
        }
      }
      return ctx.metrics.trend(weeks, ctx.auth.now());
    },
  );
}
