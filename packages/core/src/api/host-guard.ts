import { ErrorCodes } from "@agent-hub/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ApiError, isApiPath } from "./errors.ts";

/**
 * Hosts the API answers to (AD-30, DNS rebinding): `localhost:<apiPort>`,
 * `127.0.0.1:<apiPort>` and the config's `allowedHosts`, compared lower-case.
 */
export function allowedHostSet(apiPort: number, extra: readonly string[]): Set<string> {
  return new Set(
    [`localhost:${apiPort}`, `127.0.0.1:${apiPort}`, ...extra].map((host) => host.toLowerCase()),
  );
}

/** A WebSocket `Origin` is allowed when its `host` is in the allowed set. */
export function originAllowed(origin: string, allowed: ReadonlySet<string>): boolean {
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  return host.length > 0 && allowed.has(host);
}

export interface HostGuardOptions {
  apiPort: () => number;
  allowedHosts: readonly string[];
}

function wantsHtml(request: FastifyRequest): boolean {
  return String(request.headers.accept ?? "").includes("text/html");
}

/**
 * The first `onRequest` hook on the API port: every request (`/api/meta` and the static shell
 * included) needs an allowed `Host`, else 421 `host_not_allowed`. An HTML page request to
 * `127.0.0.1` is redirected to the canonical `localhost` origin, whose IndexedDB holds the key.
 */
export function installHostGuard(app: FastifyInstance, options: HostGuardOptions): void {
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    const port = options.apiPort();
    const host = String(request.headers.host ?? "").toLowerCase();
    if (!allowedHostSet(port, options.allowedHosts).has(host)) {
      throw new ApiError(421, ErrorCodes.hostNotAllowed, "Host not allowed.");
    }
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      host === `127.0.0.1:${port}` &&
      !isApiPath(request.url) &&
      wantsHtml(request)
    ) {
      return reply.redirect(`http://localhost:${port}${request.url}`, 302);
    }
  });
}

/** Route-level check for the WebSocket upgrade: a present `Origin` must match the hosts. */
export function requireAllowedOrigin(options: HostGuardOptions) {
  return async (request: FastifyRequest): Promise<void> => {
    const origin = request.headers.origin;
    if (origin === undefined) return; // non-browser client; it still needs a token
    if (!originAllowed(origin, allowedHostSet(options.apiPort(), options.allowedHosts))) {
      throw new ApiError(421, ErrorCodes.hostNotAllowed, "Origin not allowed.");
    }
  };
}
