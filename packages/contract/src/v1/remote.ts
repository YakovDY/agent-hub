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

/**
 * FB-99: why the hub's own address could not be turned on or off. `fix` is what repairs it: a
 * command to run or a link to open, null when there is none.
 */
export const RemoteAccessProblem = z.object({
  /**
   * Open: `cli_missing`, `not_running`, `not_signed_in`, `https_disabled`, `operator_required`,
   * `no_free_port`, `funnel_on`, `not_managed`, `serve_failed`, `config_failed`.
   */
  reason: z.string(),
  fix: z.string().nullable(),
});
export type RemoteAccessProblem = z.infer<typeof RemoteAccessProblem>;

/**
 * `GET /api/v1/remote` (a person's device): the hub's address for other computers. `managed`:
 * the hub turned it on itself (`remote.enable`), so `remote.disable` can turn it off; an
 * address the user wrote into the config is not managed.
 */
export const RemoteAccess = z.object({
  origin: z.string().nullable(),
  managed: z.boolean(),
});
export type RemoteAccess = z.infer<typeof RemoteAccess>;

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

/** `GET /api/v1/push/key`: the hub's VAPID public key (base64url, uncompressed P-256 point). */
export const PushKey = z.object({
  vapidPublicKey: z.string(),
});
export type PushKey = z.infer<typeof PushKey>;

/**
 * A browser push subscription as `push.subscribe` receives it. `endpoint` is a plain string so
 * a bad address reaches the core and is refused `push_endpoint_invalid` (AD-74); the core checks
 * scheme, host and length.
 */
export const PushSubscriptionIn = z.object({
  endpoint: z.string(),
  keys: z.object({
    p256dh: z.string(),
    auth: z.string(),
  }),
});
export type PushSubscriptionIn = z.infer<typeof PushSubscriptionIn>;

/**
 * Plaintext of a push before aes128gcm encryption, padded with trailing spaces to exactly 128
 * bytes. Never carries a project name, session id, tool name or any text (AD-19).
 */
export const PushPayload = z.object({
  v: z.literal(1),
  /** `account` (FB-95): an agent cannot work until the user signs in; `id` is random. */
  t: z.enum(["attention", "test", "account"]),
  id: z.string(),
});
export type PushPayload = z.infer<typeof PushPayload>;

/** Whether this device holds a push subscription at the core. */
export const DevicePush = z.enum(["on", "off"]);
export type DevicePush = z.infer<typeof DevicePush>;
