/**
 * FB-83/FB-99: the calls the core makes to another hub to pair with it and to leave it: meta,
 * the pair request with a matching code or the pairing link, the sign-in, its core id and the
 * revocation of our own device there. Following the hub is the link plugin's work.
 */
import {
  authChallengeMessage,
  CORE_LINK_FEATURE,
  CommandNames,
  CoreOs,
  DeviceId,
  type DeviceRight,
  ErrorCodes,
  GATEWAY_TOKEN_HEADER,
  hubPageOrigin,
  LinkedComputers,
  MachineLabel,
  PairRequestCreated,
  PairRequestRevealed,
  type PublicKeyJwk,
  pairRequestCode,
  pairRequestCommit,
} from "@agent-hub/contract";
import { ulid } from "ulid";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;
/** `/api/meta` is asked of computers nobody has chosen yet; its answer is small. */
const MAX_META_BYTES = 64 * 1024;
const CORE_ID = /^core_[0-9A-HJKMNP-TV-Z]{26}$/;

/** The device id of an answer, only in the form a record may hold. */
function deviceIdOf(body: Record<string, unknown> | null): string | null {
  const id = DeviceId.safeParse((body?.device as { deviceId?: unknown } | undefined)?.deviceId);
  return id.success ? id.data : null;
}

export class MachineError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;
  constructor(
    code: string,
    httpStatus: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MachineError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const unreachable = () =>
  new MachineError(ErrorCodes.machineUnreachable, 502, "The other hub does not answer.");

const refused = (code: string) =>
  new MachineError(ErrorCodes.machinePairingRefused, 409, "The other hub refused to pair.", {
    code,
  });

/** The gateway's code when this answer is its own refusal; null: the computer's. */
function roadRefusal(status: number, body: unknown): string | null {
  const error = (body as { error?: { code?: unknown; details?: { at?: unknown } } } | null)?.error;
  if (typeof error?.code !== "string") return null;
  const gateway =
    error.code.startsWith("gateway_") ||
    ((status === 401 || status === 403) && error.details?.at === "gateway");
  return gateway ? error.code.slice(0, 64) : null;
}

/** The origin as `scheme://host[:port]`: `https:`, or `http:` for a loopback name; else null. */
export const machineOrigin: (value: string) => string | null = hubPageOrigin;

/** A "pair another device" link: `<origin>/pair#code=K7QM-2XRT` (`/m/pair` for a phone). */
export function parsePairingLink(link: string): { origin: string; code: string } | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  const code = new URLSearchParams(url.hash.slice(1)).get("code");
  const origin = machineOrigin(url.origin);
  if (!origin || !code || code.length > 32 || !/^(\/m)?\/pair$/.test(url.pathname)) return null;
  return { origin, code };
}

export interface HubMeta {
  coreVersion: string;
  minClientVersion: string;
  apiVersion: number;
  epoch: string;
  features: string[];
  os: CoreOs | null;
}

interface Answer {
  status: number;
  body: Record<string, unknown> | null;
}

export class HubClient {
  private readonly fetchFn: typeof fetch;

  constructor(fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  private async call(
    origin: string,
    path: string,
    options: { body?: unknown; token?: string; timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<Answer> {
    try {
      const response = await this.fetchFn(`${origin}${path}`, {
        method: options.body === undefined ? "GET" : "POST",
        headers: {
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        // Never follow another hub elsewhere with what we send it.
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      });
      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        throw unreachable();
      }
      // The tunnel's own answer: the hub behind it is down.
      if (response.status === 502 || response.status === 504) throw unreachable();
      let size = 0;
      const chunks: Uint8Array[] = [];
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > (options.maxBytes ?? MAX_BYTES)) throw unreachable();
        chunks.push(chunk);
      }
      let body: unknown = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = null;
      }
      // FB-116: a gateway's own refusal is about the road, never about the computer behind.
      const road = roadRefusal(response.status, body);
      if (road !== null) {
        throw new MachineError(
          ErrorCodes.machineUnreachable,
          502,
          "The way through the other computer is closed.",
          { road },
        );
      }
      return {
        status: response.status,
        body: typeof body === "object" ? (body as Record<string, unknown> | null) : null,
      };
    } catch (error) {
      if (error instanceof MachineError) throw error;
      throw unreachable();
    }
  }

  /** FB-116: the same calls through a road: its gate tokens go with each. */
  through(gate: string): HubClient {
    return new HubClient((input, init) =>
      this.fetchFn(input, {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), [GATEWAY_TOKEN_HEADER]: gate },
      }),
    );
  }

  private static codeOf(answer: Answer): string {
    const code = (answer.body?.error as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? code.slice(0, 64) : `http_${answer.status}`;
  }

  async meta(origin: string, timeoutMs?: number): Promise<HubMeta> {
    const { status, body } = await this.call(origin, "/api/meta", {
      timeoutMs,
      maxBytes: MAX_META_BYTES,
    });
    if (
      status !== 200 ||
      typeof body?.apiVersion !== "number" ||
      typeof body.coreVersion !== "string" ||
      typeof body.minClientVersion !== "string" ||
      typeof body.epoch !== "string"
    ) {
      throw unreachable();
    }
    const os = CoreOs.safeParse(body.os);
    return {
      apiVersion: body.apiVersion,
      coreVersion: body.coreVersion.slice(0, 64),
      minClientVersion: body.minClientVersion,
      epoch: body.epoch,
      features: Array.isArray(body.features) ? (body.features as string[]) : [],
      os: os.success ? os.data : null,
    };
  }

  static linkable(meta: HubMeta): boolean {
    return meta.features.includes(CORE_LINK_FEATURE);
  }

  /** Redeems the code of a pairing link; the device id there. */
  async pairWithCode(
    origin: string,
    code: string,
    name: string,
    publicKey: PublicKeyJwk,
  ): Promise<string> {
    const answer = await this.call(origin, "/api/v1/pair", {
      body: { code, name, publicKey, role: "core", formFactor: "desktop" },
    });
    const deviceId = deviceIdOf(answer.body);
    if (answer.status !== 200 || deviceId === null) {
      throw refused(HubClient.codeOf(answer));
    }
    return deviceId;
  }

  /**
   * Step 1 of the matching code (the commits): the request at the other hub, not yet on its
   * user's screen, and what binds the nonce it will reveal.
   */
  async requestPairing(
    origin: string,
    name: string,
    publicKey: PublicKeyJwk,
    clientNonce: string,
    rights: DeviceRight[],
  ): Promise<{ requestId: string; nonceCommit: string }> {
    const created = await this.call(origin, "/api/v1/pair/requests", {
      body: {
        name,
        publicKey,
        role: "core",
        commit: await pairRequestCommit(clientNonce),
        // FB-104: the other hub's dialog names them; an older hub ignores them and grants none.
        rights,
      },
    });
    if (created.status === 404) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    const parsed = PairRequestCreated.safeParse(created.body);
    if (created.status !== 200 || !parsed.success) throw refused(HubClient.codeOf(created));
    const { requestId, nonceCommit } = parsed.data;
    return { requestId, nonceCommit };
  }

  /**
   * Step 2: from here on the other hub's user sees the request. The answer brings its nonce, and
   * with it the six digits; the code itself is never sent.
   */
  async revealPairing(
    origin: string,
    request: { requestId: string; nonceCommit: string },
    publicKey: PublicKeyJwk,
    clientNonce: string,
  ): Promise<string> {
    const revealed = await this.call(origin, `/api/v1/pair/requests/${request.requestId}/reveal`, {
      body: { clientNonce },
    });
    if (revealed.status !== 200) throw refused(HubClient.codeOf(revealed));
    const nonce = PairRequestRevealed.safeParse(revealed.body).data?.nonce;
    if (nonce === undefined) throw refused("expired");
    // It must be the value the other side was bound to before it saw ours.
    if ((await pairRequestCommit(nonce)) !== request.nonceCommit) {
      throw refused(ErrorCodes.pairRequestMismatch);
    }
    return pairRequestCode(publicKey, clientNonce, nonce);
  }

  /** One poll of the request; null when there was no usable answer (ask again). */
  async pairingStatus(
    origin: string,
    requestId: string,
    clientNonce: string,
    timeoutMs?: number,
  ): Promise<{ status: "pending" | "declined" | "expired" } | { deviceId: string } | null> {
    let answer: Answer;
    try {
      answer = await this.call(origin, `/api/v1/pair/requests/${requestId}/status`, {
        body: { clientNonce },
        timeoutMs,
      });
    } catch {
      return null;
    }
    if (answer.status === 404) return { status: "expired" };
    if (answer.status !== 200) return null;
    const status = answer.body?.status;
    if (status === "accepted") {
      const deviceId = deviceIdOf(answer.body);
      return deviceId === null ? null : { deviceId };
    }
    return status === "pending" || status === "declined" || status === "expired"
      ? { status }
      : null;
  }

  async signIn(origin: string, deviceId: string, privateKey: CryptoKey): Promise<string> {
    const challenge = await this.call(origin, "/api/v1/auth/challenge", { body: { deviceId } });
    const nonce = challenge.body?.nonce;
    if (challenge.status !== 200 || typeof nonce !== "string") {
      throw refused(HubClient.codeOf(challenge));
    }
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(authChallengeMessage(deviceId, nonce)),
    );
    const answer = await this.call(origin, "/api/v1/auth/token", {
      body: { deviceId, nonce, signature: Buffer.from(signature).toString("base64url") },
    });
    const token = answer.body?.token;
    if (answer.status !== 200 || typeof token !== "string") throw refused(HubClient.codeOf(answer));
    return token;
  }

  async signInWith(origin: string, deviceId: string, jwk: JsonWebKey): Promise<string> {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    return this.signIn(origin, deviceId, key);
  }

  /**
   * FB-116: `GET /api/v1/links`. `refused`: it does not let us; `expired`: our token is over;
   * null: no usable answer.
   */
  async links(
    origin: string,
    token: string,
  ): Promise<LinkedComputers["items"] | "refused" | "expired" | null> {
    const answer = await this.call(origin, "/api/v1/links", { token });
    if (answer.status === 401) return "expired";
    if (answer.status === 403 || answer.status === 404) return "refused";
    if (answer.status !== 200) return null;
    return LinkedComputers.safeParse(answer.body).data?.items ?? null;
  }

  /**
   * `Snapshot.core.coreId` (null when the other hub does not give one) and, from a hub of
   * FB-126 on, the computer's own name.
   */
  async identity(
    origin: string,
    token: string,
  ): Promise<{ coreId: string | null; deviceName: string | null; custom: boolean }> {
    const answer = await this.call(origin, "/api/v1/snapshot", { token });
    const core = answer.body?.core as
      | { coreId?: unknown; deviceName?: unknown; deviceNameCustom?: unknown }
      | undefined;
    const coreId = core?.coreId;
    const name = MachineLabel.safeParse(core?.deviceName);
    return {
      coreId:
        answer.status === 200 && typeof coreId === "string" && CORE_ID.test(coreId) ? coreId : null,
      deviceName: name.success && !/\p{Cc}/u.test(name.data) ? name.data : null,
      custom: core?.deviceNameCustom === true,
    };
  }

  /** Revokes our own device there (the one removal the role `core` may make). */
  async revoke(origin: string, token: string, deviceId: string): Promise<boolean> {
    const answer = await this.call(origin, `/api/v1/commands/${CommandNames.devicesRevoke}`, {
      token,
      body: { commandId: `cmd_${ulid()}`, deviceId },
    });
    return answer.status === 200;
  }
}
