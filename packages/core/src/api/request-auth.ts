import { type DeviceRole, ErrorCodes } from "@agent-hub/contract";
import type { FastifyRequest } from "fastify";
import { coreAccess, RIGHT_OF, ROAD_ROUTE } from "./access.ts";
import type { TokenBucket } from "./auth/rate-limit.ts";
import type { AuthState } from "./auth/state.ts";
import { type Foreign, NOTHING_FOREIGN } from "./depth.ts";
import { ApiError } from "./errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** The paired device behind the bearer token, set on token routes. */
    deviceId: string | null;
    /** FB-83: that device's role, read from the store on every request. */
    deviceRole: DeviceRole | null;
  }
}

const BEARER = /^Bearer\s+(\S+)\s*$/i;

export interface TokenGate {
  auth: Pick<AuthState, "tokens" | "roleOf" | "hasRight" | "rightsRequests">;
  /** FB-83 (AD-125): what came from another machine; absent: nothing did. */
  foreign?: Foreign;
}

function forbidden(): ApiError {
  return new ApiError(403, ErrorCodes.roleForbidden, "This device may not do that.");
}

/** `pending`: the question waits on this computer's screen; false: never asked, refused or over. */
export function rightMissing(pending: boolean): ApiError {
  return new ApiError(
    403,
    ErrorCodes.rightMissing,
    "The user of this computer has not allowed that yet.",
    { pending },
  );
}

/** 404 for what a request names when it belongs to another machine (as if it were unknown). */
export function foreignNamed(
  foreign: Foreign,
  named: { sessionId?: unknown; projectId?: unknown; provider?: unknown },
): ApiError | null {
  const { sessionId, projectId, provider } = named;
  if (typeof sessionId === "string" && foreign.session(sessionId)) {
    return new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
  }
  if (typeof projectId === "string" && foreign.project(projectId)) {
    return new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
  }
  if (typeof provider === "string" && foreign.provider(provider)) {
    return new ApiError(404, ErrorCodes.notFound, "Unknown provider.");
  }
  return null;
}

/**
 * Route-level `onRequest` for token routes: runs before body parsing. No header or an
 * unknown token is 401 `unauthenticated`; a known expired one is 401 `token_expired`. A `core`
 * device is refused 403 `role_forbidden` on anything `access.ts` does not list for it, 403
 * `right_missing` for what needs a right it does not have, and gets
 * 404 for a path or query that names something of another machine (FB-83).
 */
export function requireToken(gate: TokenGate) {
  return async (request: FastifyRequest): Promise<void> => {
    const match = BEARER.exec(String(request.headers.authorization ?? ""));
    if (!match?.[1]) {
      throw new ApiError(401, ErrorCodes.unauthenticated, "A device token is required.");
    }
    admitToken(gate, request, match[1]);
  };
}

/**
 * The device behind a token, checked for this request (also the gate token of the road, FB-116).
 * Returns when the token ends.
 */
export function admitToken(gate: TokenGate, request: FastifyRequest, token: string): number {
  const check = gate.auth.tokens.check(token);
  if (!check.ok) {
    throw new ApiError(
      401,
      check.error,
      check.error === ErrorCodes.tokenExpired ? "Token expired." : "Unknown token.",
    );
  }
  authorize(gate, request, check.deviceId);
  return check.expiresAt;
}

/**
 * `preHandler` for every route (AD-76): a body may arrive long after the token was checked, so
 * the device, its role and its right are read again once the body is there, before anything
 * runs. A route without a token is left alone.
 */
export function recheckDevice(gate: TokenGate) {
  return async (request: FastifyRequest): Promise<void> => {
    if (request.deviceId !== null) authorize(gate, request, request.deviceId);
  };
}

/** What a known device may do with this request, as the store has it now. */
function authorize(gate: TokenGate, request: FastifyRequest, deviceId: string): void {
  const { auth } = gate;
  const role = auth.roleOf(deviceId);
  if (role === null) {
    throw new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");
  }
  request.deviceId = deviceId;
  request.deviceRole = role;
  if (role !== "core") return;
  const needed = coreAccess(request.method, request.routeOptions.url ?? "");
  if (needed === "person") throw forbidden();
  // FB-104: read from the store each time, so taking it back works at once.
  const right = RIGHT_OF[needed];
  if (right !== undefined && !auth.hasRight(deviceId, right)) {
    throw rightMissing(auth.rightsRequests.waiting(deviceId));
  }
  // The road's ids are the far computer's: what is foreign here says nothing about them.
  if (request.routeOptions.url === ROAD_ROUTE) return;
  const refused = foreignNamed(gate.foreign ?? NOTHING_FOREIGN, {
    ...(request.query as Record<string, unknown>),
    ...(request.params as Record<string, unknown>),
  });
  if (refused) throw refused;
}

/** Route-level `onRequest`: one token from the bucket per request, else 429 `rate_limited`. */
export function rateLimited(bucket: TokenBucket) {
  return async (): Promise<void> => {
    if (!bucket.take()) {
      throw new ApiError(429, ErrorCodes.rateLimited, "Too many requests; try again later.");
    }
  };
}

/** Parses a body with a zod schema; failure is 400 `bad_request` (no details echoed). */
export function parseBody<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid request body.");
  return result.data;
}
