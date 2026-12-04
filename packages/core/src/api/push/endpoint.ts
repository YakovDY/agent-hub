/**
 * Subscription checks (AD-74): an endpoint is `https:`, has no user info, is at most 2,048
 * characters and its host matches `pushEndpointHosts`, so a paired device cannot make the core
 * post to arbitrary or LAN addresses. Keys are base64url of the right size.
 */

export const ENDPOINT_MAX = 2048;

/** `host` matches an allowlist entry: an exact host, or `*.suffix` for any subdomain of it. */
export function hostAllowed(host: string, allowed: readonly string[]): boolean {
  const name = host.toLowerCase();
  return allowed.some((entry) => {
    const pattern = entry.toLowerCase();
    if (pattern.startsWith("*."))
      return name.endsWith(pattern.slice(1)) && name.length > pattern.length - 1;
    return name === pattern;
  });
}

/** Why `endpoint` cannot be used, or null when it can. The reason names no part of it. */
export function endpointProblem(endpoint: string, allowed: readonly string[]): string | null {
  if (endpoint.length === 0 || endpoint.length > ENDPOINT_MAX) return "length";
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:") return "scheme";
  if (url.username !== "" || url.password !== "") return "user info";
  // `web-push` connects with `url.parse`, which reads some spellings (`%2E`, `\\`, `@`, tabs)
  // differently from `new URL`; only a plain authority is accepted.
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\//.test(endpoint)) return "authority";
  // `url.parse` drops a host name longer than DNS allows, and the request would go to localhost.
  if (url.hostname.length > 253) return "host";
  if (!hostAllowed(url.hostname, allowed)) return "host";
  return null;
}

const KEY = /^[A-Za-z0-9_-]+$/;

/** `p256dh` is a 65-byte uncompressed point and `auth` 16 bytes, both base64url. */
export function keysProblem(keys: { p256dh: string; auth: string }): string | null {
  if (!KEY.test(keys.p256dh) || !KEY.test(keys.auth)) return "keys";
  const point = Buffer.from(keys.p256dh, "base64url");
  const secret = Buffer.from(keys.auth, "base64url");
  if (point.length !== 65 || point[0] !== 0x04) return "p256dh";
  if (secret.length !== 16) return "auth";
  return null;
}
