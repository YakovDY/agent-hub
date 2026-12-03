import { ErrorCodes, remoteHostOf } from "@agent-hub/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ApiError, isApiPath } from "./errors.ts";

/** Where a request arrived: on a loopback name, or through the tunnel's remote name. */
export type OriginKind = "local" | "remote";

declare module "fastify" {
  interface FastifyRequest {
    /** The host this request is for, after the guard (`Host` or a trusted `X-Forwarded-Host`). */
    effectiveHost: string;
    /** `remote` when the effective host is in the remote set, else `local`. */
    originKind: OriginKind;
  }
}

export interface HostGuardOptions {
  apiPort: () => number;
  /** `config.allowedHosts`: more remote host names (exact `Host` values, with port if any). */
  allowedHosts: readonly string[];
  /** `config.remoteOrigin`, or null. */
  remoteOrigin: string | null;
  /** `config.trustForwardedHost`. */
  trustForwardedHost: boolean;
}

/** Loopback names the API answers to: `localhost:<apiPort>` and `127.0.0.1:<apiPort>`. */
export function loopbackHostSet(apiPort: number): Set<string> {
  return new Set([`localhost:${apiPort}`, `127.0.0.1:${apiPort}`]);
}

/** The remote set: the `remoteOrigin` host plus `allowedHosts`, lower-case, never a loopback name. */
export function remoteHostSet(
  apiPort: number,
  options: Pick<HostGuardOptions, "allowedHosts" | "remoteOrigin">,
): Set<string> {
  const loopback = loopbackHostSet(apiPort);
  const hosts = [
    ...(options.remoteOrigin === null ? [] : [remoteHostOf(options.remoteOrigin)]),
    ...options.allowedHosts.map((host) => host.toLowerCase()),
  ];
  return new Set(hosts.filter((host) => !loopback.has(host)));
}

/** The origin a request with this effective host must name in `Origin`. */
export function originFor(kind: OriginKind, effectiveHost: string): string {
  return `${kind === "remote" ? "https" : "http"}://${effectiveHost}`;
}

const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function peerIsLoopback(request: FastifyRequest): boolean {
  return LOOPBACK_PEERS.has(request.raw.socket.remoteAddress ?? "");
}

function notAllowed(what: string): ApiError {
  return new ApiError(421, ErrorCodes.hostNotAllowed, `${what} not allowed.`);
}

export interface Resolved {
  effectiveHost: string;
  originKind: OriginKind;
}

/**
 * AD-71 steps 1-5. Returns the effective host and its kind, or throws 421. `forwarded` is the
 * raw `X-Forwarded-Host` header (undefined when absent; an array when it was repeated).
 */
export function resolveHost(
  host: string,
  forwarded: string | string[] | undefined,
  peerLoopback: boolean,
  apiPort: number,
  options: HostGuardOptions,
): Resolved {
  // 1. More than one X-Forwarded-Host header, or a comma-separated value.
  if (Array.isArray(forwarded)) throw notAllowed("Host");
  if (forwarded?.includes(",")) throw notAllowed("Host");
  const forwardedHost = forwarded?.toLowerCase();
  const remote = remoteHostSet(apiPort, options);
  // 2. A remote Host; a forwarded host, if present, must equal it.
  if (remote.has(host)) {
    if (forwardedHost !== undefined && forwardedHost !== host) throw notAllowed("Host");
    return { effectiveHost: host, originKind: "remote" };
  }
  if (loopbackHostSet(apiPort).has(host)) {
    // 3. A loopback Host with a forwarded host: only from a loopback peer, with trust on, and
    // only a remote name (a loopback name there is never accepted).
    if (forwardedHost !== undefined) {
      if (options.trustForwardedHost && peerLoopback && remote.has(forwardedHost)) {
        return { effectiveHost: forwardedHost, originKind: "remote" };
      }
      throw notAllowed("Host");
    }
    // 4. A plain loopback Host.
    return { effectiveHost: host, originKind: "local" };
  }
  // 5. Anything else.
  throw notAllowed("Host");
}

function wantsHtml(request: FastifyRequest): boolean {
  return String(request.headers.accept ?? "").includes("text/html");
}

/**
 * The first `onRequest` hook on the API port: every request (`/api/meta` and the static shell
 * included) needs an allowed host (AD-71) and, when it carries `Origin`, exactly the origin it
 * arrived on, else 421 `host_not_allowed`. An HTML page request on `127.0.0.1` is redirected to
 * the canonical `localhost` origin, whose IndexedDB holds the key. Tailscale identity headers
 * are never read and no CORS header is ever sent.
 */
export function installHostGuard(app: FastifyInstance, options: HostGuardOptions): void {
  app.decorateRequest("effectiveHost", "");
  app.decorateRequest("originKind", "local");
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    const port = options.apiPort();
    const host = String(request.headers.host ?? "").toLowerCase();
    const resolved = resolveHost(
      host,
      request.headers["x-forwarded-host"],
      peerIsLoopback(request),
      port,
      options,
    );
    request.effectiveHost = resolved.effectiveHost;
    request.originKind = resolved.originKind;

    const origin = request.headers.origin;
    if (
      origin !== undefined &&
      origin.toLowerCase() !== originFor(resolved.originKind, resolved.effectiveHost)
    ) {
      throw notAllowed("Origin");
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      resolved.originKind === "local" &&
      resolved.effectiveHost === `127.0.0.1:${port}` &&
      !isApiPath(request.url) &&
      wantsHtml(request)
    ) {
      return reply.redirect(`http://localhost:${port}${request.url}`, 302);
    }
  });
}

/**
 * Route-level check for the WebSocket upgrade: a present `Origin` must name the effective
 * origin the guard computed (the guard already refuses it; this keeps the route safe alone).
 */
export function requireAllowedOrigin() {
  return async (request: FastifyRequest): Promise<void> => {
    const origin = request.headers.origin;
    if (origin === undefined) return; // non-browser client; it still needs a token
    if (origin.toLowerCase() !== originFor(request.originKind, request.effectiveHost)) {
      throw notAllowed("Origin");
    }
  };
}
