// The hub's HTTP API as a paired device: P-256 key, challenge/token sign-in, commands.
import { webcrypto } from "node:crypto";
import { base64url, commandId } from "./util.mjs";

const { subtle } = webcrypto;
const KEY_ALGO = { name: "ECDSA", namedCurve: "P-256" };
const COMMAND_TIMEOUT_MS = 120_000;

/** Same string the core verifies (`authChallengeMessage` in the contract). */
export function challengeMessage(deviceId, nonce) {
  return `agent-hub/v1/auth\n${deviceId}\n${nonce}`;
}

function errorOf(status, body) {
  const e = body?.error ?? body ?? {};
  return { code: typeof e.code === "string" ? e.code : `http_${status}`, details: e.details };
}

async function request(fetchFn, baseUrl, method, path, { token, body, timeoutMs = 30_000 } = {}) {
  try {
    const res = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // empty or non-JSON body
    }
    // A 200 whose body was cut off or is not an object is a broken connection, not an answer.
    if (res.status === 200 && (json === null || typeof json !== "object")) {
      return { status: 0, body: null, networkError: "bad_body" };
    }
    return { status: res.status, body: json };
  } catch (error) {
    return { status: 0, body: null, networkError: error?.name ?? "error" };
  }
}

/** Pairs a new device with a code the user created. Returns the record to store. */
export async function pairDevice({ baseUrl, code, name, fetchFn = fetch }) {
  const pair = await subtle.generateKey(KEY_ALGO, true, ["sign", "verify"]);
  const publicKey = await subtle.exportKey("jwk", pair.publicKey);
  const privateKey = await subtle.exportKey("jwk", pair.privateKey);
  const res = await request(fetchFn, baseUrl, "POST", "/api/v1/pair", {
    body: {
      code,
      name,
      publicKey: { kty: publicKey.kty, crv: publicKey.crv, x: publicKey.x, y: publicKey.y },
      formFactor: "desktop",
    },
  });
  if (res.status === 0) throw new Error(`the hub is not reachable at ${baseUrl}`);
  if (res.status !== 200) {
    const { code: errCode } = errorOf(res.status, res.body);
    // A code for another device (`target: remote`) is bound to the tunnel origin, so here it
    // looks like a wrong one.
    const hint =
      errCode === "pairing_code_invalid"
        ? "the guard needs a local code: use the settings button «Спарити пристрій» (codes from «Спарити інший пристрій» work only through the remote address) or `agent-hub pair`"
        : "create a new pairing code and retry";
    throw new Error(`pairing refused (${errCode}); ${hint}`);
  }
  return { deviceId: res.body.device.deviceId, name, privateKey, pairedAt: Date.now() };
}

export class HubClient {
  /** `device` is the stored record; `fetchFn` and `now` are injectable. */
  constructor({ baseUrl, device, fetchFn = fetch, now = () => Date.now() }) {
    this.baseUrl = baseUrl;
    this.device = device;
    this.fetchFn = fetchFn;
    this.now = now;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.keyPromise = null;
  }

  async #key() {
    this.keyPromise ??= subtle.importKey("jwk", this.device.privateKey, KEY_ALGO, false, ["sign"]);
    return this.keyPromise;
  }

  /** Signs in again; `{ok:true}` or `{ok:false, code}` (`hub_unreachable`, `device_unknown`, ...). */
  async signIn() {
    this.token = null;
    const challenge = await request(this.fetchFn, this.baseUrl, "POST", "/api/v1/auth/challenge", {
      body: { deviceId: this.device.deviceId },
    });
    if (challenge.status === 0) return { ok: false, code: "hub_unreachable" };
    if (challenge.status !== 200)
      return { ok: false, ...errorOf(challenge.status, challenge.body) };
    const { nonce } = challenge.body;
    if (typeof nonce !== "string") return { ok: false, code: "hub_unreachable" };
    const signature = await subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      await this.#key(),
      new TextEncoder().encode(challengeMessage(this.device.deviceId, nonce)),
    );
    const token = await request(this.fetchFn, this.baseUrl, "POST", "/api/v1/auth/token", {
      body: {
        deviceId: this.device.deviceId,
        nonce,
        signature: base64url(new Uint8Array(signature)),
      },
    });
    if (token.status === 0) return { ok: false, code: "hub_unreachable" };
    if (token.status !== 200) return { ok: false, ...errorOf(token.status, token.body) };
    if (typeof token.body.token !== "string" || Number.isNaN(Date.parse(token.body.expiresAt))) {
      return { ok: false, code: "hub_unreachable" };
    }
    this.token = token.body.token;
    this.tokenExpiresAt = Date.parse(token.body.expiresAt);
    return { ok: true };
  }

  /** One authenticated call; signs in first when needed and once more after a 401. */
  async #call(method, path, body, timeoutMs) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!this.token || this.now() >= this.tokenExpiresAt - 30_000) {
        const signed = await this.signIn();
        if (!signed.ok) return { ok: false, status: 0, code: signed.code };
      }
      const res = await request(this.fetchFn, this.baseUrl, method, path, {
        token: this.token,
        body,
        timeoutMs,
      });
      if (res.status === 0) return { ok: false, status: 0, code: "hub_unreachable" };
      if (res.status === 401 && attempt === 0) {
        this.token = null; // expired, or the core restarted and forgot it
        continue;
      }
      return {
        ok: res.status === 200,
        status: res.status,
        body: res.body,
        ...(res.status === 200 ? {} : errorOf(res.status, res.body)),
      };
    }
    return { ok: false, status: 401, code: "unauthenticated" };
  }

  async snapshot() {
    const res = await this.#call("GET", "/api/v1/snapshot", undefined, 30_000);
    if (res.ok && !Array.isArray(res.body?.sessions))
      return { ok: false, status: 0, code: "hub_unreachable" };
    return res;
  }

  /** `{ok, status, code?, body}`; a rejected command carries the API's `code`. */
  async command(name, fields) {
    return this.#call(
      "POST",
      `/api/v1/commands/${name}`,
      { commandId: commandId(this.now()), ...fields },
      COMMAND_TIMEOUT_MS,
    );
  }
}
