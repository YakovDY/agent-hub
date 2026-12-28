/** FB-116: which headers cross the road. What is about one connection stays on it. */
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { GATEWAY_TOKEN_HEADER } from "@agent-hub/contract";

const HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "expect",
  "http2-settings",
  GATEWAY_TOKEN_HEADER,
];
/** Who and where the caller is, as seen on this side; the far guard must see its own only. */
const CALLER = ["host", "origin", "referer", "cookie", "forwarded", "via", "x-real-ip"];
const CALLER_PREFIX = /^(x-forwarded-|tailscale-)/;

/** The names a `Connection` header adds to the hop-by-hop ones. */
function named(headers: IncomingHttpHeaders): string[] {
  return String(headers.connection ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase());
}

function without(headers: IncomingHttpHeaders, drop: (name: string) => boolean) {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !drop(name)) out[name] = value;
  }
  return out;
}

/**
 * What goes to the next computer. `authorization` is copied with the rest and never looked at.
 * The body's framing is taken from what Node parsed, so that `Connection` cannot remove it.
 * `socket`: the handshake's own headers are made anew.
 */
export function requestHeaders(
  headers: IncomingHttpHeaders,
  options: { host: string; gate: string | null; socket?: boolean },
): OutgoingHttpHeaders {
  const drop = new Set([...HOP, ...CALLER, ...named(headers)]);
  const out = without(
    headers,
    (name) =>
      drop.has(name) ||
      CALLER_PREFIX.test(name) ||
      (options.socket === true && name.startsWith("sec-websocket-")),
  );
  if (headers["content-length"] !== undefined) out["content-length"] = headers["content-length"];
  else if (headers["transfer-encoding"] !== undefined) out["transfer-encoding"] = "chunked";
  out.host = options.host;
  if (options.gate !== null) out[GATEWAY_TOKEN_HEADER] = options.gate;
  return out;
}

/** What comes back. A cookie of a computer behind must not become this address's. */
export function answerHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const drop = new Set([...HOP, ...named(headers), "set-cookie"]);
  return without(headers, (name) => drop.has(name));
}
