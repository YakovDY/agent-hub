/**
 * One request of an op to the other hub (FB-83 R4): what an op answers when the link is down,
 * and the other hub's error codes as the plugin's. Nothing the other hub wrote goes into an
 * error: codes only.
 */
import { ProviderError, type ProviderErrorCode } from "@agent-hub/contract/provider/v2";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { LinkRequest, RemoteLink } from "./link.ts";

export const REASON_OFFLINE = "machine_offline";

export function offline(): ProviderError {
  return new ProviderError("busy", REASON_OFFLINE, { details: { reason: REASON_OFFLINE } });
}

export function isOnline(link: RemoteLink): boolean {
  return link.status.link === "online";
}

/** The other hub's error codes (API v1) as a plugin's result codes. */
const CODES: Readonly<Record<string, ProviderErrorCode>> = {
  bad_request: "bad_request",
  not_found: "not_found",
  project_not_found: "not_found",
  session_not_found: "session_not_found",
  subagent_not_found: "subagent_not_found",
  transcript_unavailable: "transcript_unavailable",
  transcript_missing: "transcript_missing",
  session_not_live: "not_live",
  session_live: "live",
  session_not_working: "not_working",
  channel_busy: "busy",
  history_unavailable: "busy",
  host_limit_reached: "limit",
  unsupported: "unsupported",
};

export function refusedThere(response: HttpResponse): ProviderError {
  const code = errorCodeOf(response);
  return new ProviderError(
    Object.hasOwn(CODES, code) ? (CODES[code] as ProviderErrorCode) : "internal",
  );
}

/**
 * The body of a 200 answer. A link that is not up, or is lost on the way, is `busy` with the
 * reason `machine_offline`; any other status is the plugin's error for the other hub's code.
 */
export async function fetchThere(
  link: RemoteLink,
  path: string,
  request: LinkRequest = {},
): Promise<unknown> {
  const response = await sendThere(link, path, request);
  if (response.status !== 200) throw refusedThere(response);
  return response.body;
}

export async function sendThere(
  link: RemoteLink,
  path: string,
  request: LinkRequest = {},
): Promise<HttpResponse> {
  if (!isOnline(link)) throw offline();
  try {
    return await link.request(path, request);
  } catch (error) {
    if (error instanceof LinkError) throw offline();
    throw error;
  }
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `cmd_` and a ULID made of these bytes: the same bytes, the same command id. */
export function commandIdOf(bytes: Uint8Array): string {
  const chars = Array.from({ length: 26 }, (_, index) =>
    CROCKFORD.charAt((bytes[index] ?? 0) % (index === 0 ? 8 : 32)),
  );
  return `cmd_${chars.join("")}`;
}

export function newCommandId(): string {
  return commandIdOf(crypto.getRandomValues(new Uint8Array(26)));
}
