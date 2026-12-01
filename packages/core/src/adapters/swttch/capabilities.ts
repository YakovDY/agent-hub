/**
 * The one Swttch control-route call E01 makes (C6, AD-8): `POST
 * http://127.0.0.1:<port>/internal/session-control` with header `x-ccg-token` and body
 * `{"sessionId": <an admitted entry's sessionId>, "action": "capabilities"}`. Swttch 0.39.1
 * answers `capabilities` before it looks at `sessionId`; the plugin's own forwarder always
 * sends one, so the hub does too. No other action, route or method is ever called here.
 */
import { z } from "zod";

export const CAPABILITIES_TIMEOUT_MS = 2000;
/** A reply body larger than this is a bad reply. */
export const CAPABILITIES_MAX_BYTES = 64 * 1024;
export const ACTION_NAME_MAX = 64;
export const ACTIONS_MAX = 64;

/** The 0.39.1 reply: `{ok: true, actions: [...]}`; a `version` is kept when one is sent. */
export const CapabilitiesReply = z.object({
  ok: z.boolean().optional(),
  actions: z
    .array(
      z
        .string()
        .min(1)
        .max(ACTION_NAME_MAX)
        .regex(/^[\x21-\x7e]+$/),
    )
    .max(ACTIONS_MAX),
  version: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
});

export type CapabilitiesFailure = "refused" | "timeout" | "status" | "bad_reply";

export type CapabilitiesResult =
  | { ok: true; actions: string[]; version: string | null }
  | { ok: false; reason: CapabilitiesFailure; status?: number };

export interface CapabilitiesTarget {
  port: number;
  token: string;
  sessionId: string;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** The request body (exported so tests can assert it is the only one ever sent). */
export function capabilitiesBody(sessionId: string): string {
  return JSON.stringify({ sessionId, action: "capabilities" });
}

/** Reads the reply as a `CapabilitiesResult`; never throws. */
export function parseCapabilitiesReply(text: string): CapabilitiesResult {
  if (text.length > CAPABILITIES_MAX_BYTES) return { ok: false, reason: "bad_reply" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "bad_reply" };
  }
  const parsed = CapabilitiesReply.safeParse(raw);
  if (!parsed.success || parsed.data.ok === false) return { ok: false, reason: "bad_reply" };
  return { ok: true, actions: [...parsed.data.actions], version: parsed.data.version ?? null };
}

/** Calls `capabilities` once. Never throws; errors become a reason code. */
export async function callCapabilities(
  fetchFn: FetchFn,
  target: CapabilitiesTarget,
  timeoutMs = CAPABILITIES_TIMEOUT_MS,
): Promise<CapabilitiesResult> {
  let response: Response;
  try {
    response = await fetchFn(`http://127.0.0.1:${target.port}/internal/session-control`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ccg-token": target.token },
      body: capabilitiesBody(target.sessionId),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    return {
      ok: false,
      reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "refused",
    };
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    return {
      ok: false,
      reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "bad_reply",
    };
  }
  if (response.status < 200 || response.status > 299) {
    return { ok: false, reason: "status", status: response.status };
  }
  return parseCapabilitiesReply(text);
}
