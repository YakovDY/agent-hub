import {
  CommandNames,
  ProvidersRefreshUsageAccepted,
  type UsageSnapshot,
  UsageSnapshot as UsageSnapshotSchema,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** The core's op is cut at 15 s; the read gets a little more. */
export const USAGE_TIMEOUT_MS = 20_000;

/**
 * `GET /api/v1/providers/{provider}/usage` (FB-49 P8): the provider's last usage snapshot.
 * 404 (`not_found`) means it has none: callers treat that as "hidden".
 */
export function getProviderUsage(token: string, provider: string): Promise<UsageSnapshot> {
  return requestJson(`/api/v1/providers/${encodeURIComponent(provider)}/usage`, {
    token,
    schema: UsageSnapshotSchema,
    timeoutMs: USAGE_TIMEOUT_MS,
  });
}

/**
 * `providers.refreshUsage`: asks the provider for fresh limits (the core runs at most one op per
 * 30 s per provider and answers the cached snapshot in between). Resolves with the snapshot, or
 * null when the provider has none.
 */
export async function refreshProviderUsage(
  token: string,
  provider: string,
): Promise<UsageSnapshot | null> {
  const { result } = await sendCommand(
    CommandNames.providersRefreshUsage,
    { provider },
    { token, schema: ProvidersRefreshUsageAccepted, timeoutMs: USAGE_TIMEOUT_MS },
  );
  return result.usage;
}
