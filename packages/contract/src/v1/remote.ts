import { z } from "zod";

/** Why `text` is not a usable remote origin, or null when it is (AD-71). */
export function remoteOriginProblem(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "must be a URL like https://desk.<tailnet>.ts.net";
  }
  if (url.protocol !== "https:") return "must use https:";
  if (url.username !== "" || url.password !== "") return "must not carry user info";
  if (text.toLowerCase() !== url.origin) {
    return "must be an origin only (no path, query, fragment or trailing slash)";
  }
  const host = url.hostname;
  if (host === "localhost" || host.endsWith(".localhost")) return "must not be a loopback name";
  if (host.startsWith("[") || host.includes(":") || /^[0-9.]+$/.test(host)) {
    return "must be a host name, not an IP literal";
  }
  return null;
}

/**
 * The tunnel's HTTPS origin, e.g. `https://desk.<tailnet>.ts.net`: `https:` only, origin only,
 * no user info, host neither a loopback name nor an IP literal (AD-71).
 */
export const RemoteOrigin = z.string().superRefine((value, ctx) => {
  const problem = remoteOriginProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: `remoteOrigin ${problem}` });
});
export type RemoteOrigin = z.infer<typeof RemoteOrigin>;

/** `URL.host` of a valid remote origin, lower-case (default port omitted). */
export function remoteHostOf(origin: string): string {
  return new URL(origin).host.toLowerCase();
}

/** Where a pairing code may be redeemed (AD-72). */
export const PairingTarget = z.enum(["local", "remote"]);
export type PairingTarget = z.infer<typeof PairingTarget>;

export const FormFactor = z.enum(["desktop", "phone"]);
export type FormFactor = z.infer<typeof FormFactor>;

export const DeviceOrigin = z.enum(["local", "remote"]);
export type DeviceOrigin = z.infer<typeof DeviceOrigin>;

export const DeviceKind = z.enum(["desk", "remote", "phone"]);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** `desk` (paired locally), `phone`, else `remote` (a remote desktop). */
export function deviceKindOf(origin: DeviceOrigin, formFactor: FormFactor): DeviceKind {
  if (formFactor === "phone") return "phone";
  return origin === "local" ? "desk" : "remote";
}
