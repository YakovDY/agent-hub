import { TrendMetrics, WeeklyMetrics } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/**
 * `GET /api/v1/metrics/weekly`: the core's weekly read, parsed with the contract. Without
 * `week` the core answers its current UTC week.
 */
export function fetchWeeklyMetrics(token: string, week?: string): Promise<WeeklyMetrics> {
  const search = week ? `?${new URLSearchParams({ week }).toString()}` : "";
  return requestJson(`/api/v1/metrics/weekly${search}`, { token, schema: WeeklyMetrics });
}

/** `GET /api/v1/metrics/trend?weeks=N`: the last N ISO weeks, oldest first (FB-74). */
export function fetchMetricsTrend(token: string, weeks = 8): Promise<TrendMetrics> {
  return requestJson(`/api/v1/metrics/trend?weeks=${weeks}`, { token, schema: TrendMetrics });
}
