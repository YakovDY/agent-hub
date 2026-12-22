import { type DeviceRole, ErrorCodes } from "@agent-hub/contract";
import type { FastifyRequest } from "fastify";
import { coreMayCall } from "./access.ts";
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
  auth: Pick<AuthState, "tokens" | "roleOf">;
  /** FB-83 (AD-125): what came from another machine; absent: nothing did. */
  foreign?: Foreign;
}

function forbidden(): ApiError {
  return new ApiError(403, ErrorCodes.roleForbidden, "This device may not do that.");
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
 * device is refused 403 `role_forbidden` on anything `access.ts` does not list for it, and gets
 * 404 for a path or query that names something of another machine (FB-83).
 */
export function requireToken(gate: TokenGate) {
  const { auth } = gate;
  return async (request: FastifyRequest): Promise<void> => {
    const match = BEARER.exec(String(request.headers.authorization ?? ""));
    if (!match?.[1]) {
      throw new ApiError(401, ErrorCodes.unauthenticated, "A device token is required.");
    }
    const check = auth.tokens.check(match[1]);
    if (!check.ok) {
      throw new ApiError(
        401,
        check.error,
        check.error === ErrorCodes.tokenExpired ? "Token expired." : "Unknown token.",
      );
    }
    const role = auth.roleOf(check.deviceId);
    if (role === null) {
      throw new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");
    }
    request.deviceId = check.deviceId;
    request.deviceRole = role;
    if (role !== "core") return;
    if (!coreMayCall(request.method, request.routeOptions.url ?? "")) throw forbidden();
    const refused = foreignNamed(gate.foreign ?? NOTHING_FOREIGN, {
      ...(request.query as Record<string, unknown>),
      ...(request.params as Record<string, unknown>),
    });
    if (refused) throw refused;
  };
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
