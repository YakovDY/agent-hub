/**
 * FB-116 (AD-126): the road to the other hub: its own address, or through other hubs that carry
 * the requests. The core works out the roads and signs in at the gateways; here they are only
 * taken. A gateway's refusal is about the road, never about our pairing.
 */
import { GATEWAY_TOKEN_HEADER } from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import type { HttpResponse } from "./http.ts";

/** Its own address is tried first and not waited for long while there is another road. */
export const DIRECT_TIMEOUT_MS = 3000;
/** On a road through others, its own address is asked this often. */
export const PROBE_MS = 60_000;
/** How long the core has to sign in at a gateway again. */
export const RENEW_WAIT_MS = 5000;
/** What a socket's close reason starts with when the gateway itself ended it. */
export const GATEWAY_REASON = "gateway:";

export interface Road {
  /** The gateways' core ids; empty: its own address. */
  via: string[];
  /** Every path of the other hub's API goes behind this. */
  base: string;
  /** The gateways' tokens; null on its own address. */
  gate: string | null;
}

export const roadKey = (road: Road) => road.via.join();

export function roadsOf(origin: string | null | undefined, vias: readonly ViaRoad[]): Road[] {
  return [...(origin ? [{ via: [], base: origin, gate: null }] : []), ...vias];
}

export const gateHeaders = (road: Road): Record<string, string> =>
  road.gate === null ? {} : { [GATEWAY_TOKEN_HEADER]: road.gate };

/** The answer is a gateway's own refusal, not the other hub's. */
export function refusedByGateway(response: HttpResponse): boolean {
  const error = (response.body as { error?: { code?: unknown; details?: { at?: unknown } } } | null)
    ?.error;
  if (typeof error?.code !== "string") return false;
  if (error.code.startsWith("gateway_")) return true;
  return (response.status === 401 || response.status === 403) && error.details?.at === "gateway";
}
