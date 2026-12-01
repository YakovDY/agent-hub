/**
 * A Node WebCrypto device for tests: it pairs, signs challenges (ECDSA P-256, P1363) and
 * calls the API through any transport (Fastify `inject` or real HTTP).
 */
import { webcrypto } from "node:crypto";
import {
  AuthChallengeResponse,
  AuthTokenResponse,
  authChallengeMessage,
  type Device,
  DevicesList,
  PairResponse,
  type PublicKeyJwk,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";

const { subtle } = webcrypto;

export interface HttpResult {
  status: number;
  body: unknown;
  headers: Record<string, unknown>;
}

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
}

export type Http = (request: HttpRequest) => Promise<HttpResult>;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Transport over `app.inject`, with an allowed `Host`. */
export function injectHttp(app: FastifyInstance, host: string): Http {
  return async (request) => {
    const headers: Record<string, string> = { host, ...request.headers };
    if (request.token !== undefined) headers.authorization = `Bearer ${request.token}`;
    const response = await app.inject({
      method: request.method,
      url: request.url,
      headers,
      ...(request.body === undefined ? {} : { payload: request.body as object }),
    });
    return {
      status: response.statusCode,
      body: parseJson(response.body),
      headers: response.headers,
    };
  };
}

/** Transport over real HTTP (`fetch`) to a listening core. */
export function fetchHttp(baseUrl: string): Http {
  return async (request) => {
    const headers: Record<string, string> = { ...request.headers };
    if (request.token !== undefined) headers.authorization = `Bearer ${request.token}`;
    if (request.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}${request.url}`, {
      method: request.method,
      headers,
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    });
    return {
      status: response.status,
      body: parseJson(await response.text()),
      headers: Object.fromEntries(response.headers),
    };
  };
}

export function newCommandId(): string {
  return `cmd_${ulid()}`;
}

export class DeviceClient {
  readonly http: Http;
  readonly keyPair: webcrypto.CryptoKeyPair;
  readonly publicKey: PublicKeyJwk;
  deviceId: string | null = null;
  token: string | null = null;

  private constructor(http: Http, keyPair: webcrypto.CryptoKeyPair, publicKey: PublicKeyJwk) {
    this.http = http;
    this.keyPair = keyPair;
    this.publicKey = publicKey;
  }

  static async create(http: Http): Promise<DeviceClient> {
    const keyPair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ])) as webcrypto.CryptoKeyPair;
    const jwk = await subtle.exportKey("jwk", keyPair.publicKey);
    return new DeviceClient(http, keyPair, jwk as PublicKeyJwk);
  }

  /** Signs the challenge string; WebCrypto ECDSA output is already IEEE P1363 (64 bytes). */
  async sign(deviceId: string, nonce: string): Promise<string> {
    const signature = await subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.keyPair.privateKey,
      new TextEncoder().encode(authChallengeMessage(deviceId, nonce)),
    );
    return Buffer.from(signature).toString("base64url");
  }

  pairRaw(code: string, name = "Test device"): Promise<HttpResult> {
    return this.http({
      method: "POST",
      url: "/api/v1/pair",
      body: { code, name, publicKey: this.publicKey },
    });
  }

  async pair(code: string, name = "Test device"): Promise<Device> {
    const response = await this.pairRaw(code, name);
    if (response.status !== 200) {
      throw new Error(`pair answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    const { device } = PairResponse.parse(response.body);
    this.deviceId = device.deviceId;
    return device;
  }

  challengeRaw(deviceId = this.deviceId): Promise<HttpResult> {
    return this.http({ method: "POST", url: "/api/v1/auth/challenge", body: { deviceId } });
  }

  async challenge(): Promise<AuthChallengeResponse> {
    const response = await this.challengeRaw();
    if (response.status !== 200) {
      throw new Error(`challenge answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    return AuthChallengeResponse.parse(response.body);
  }

  tokenRaw(body: { deviceId: string; nonce: string; signature: string }): Promise<HttpResult> {
    return this.http({ method: "POST", url: "/api/v1/auth/token", body });
  }

  async signIn(): Promise<AuthTokenResponse> {
    const deviceId = this.deviceId;
    if (!deviceId) throw new Error("not paired");
    const { nonce } = await this.challenge();
    const response = await this.tokenRaw({
      deviceId,
      nonce,
      signature: await this.sign(deviceId, nonce),
    });
    if (response.status !== 200) {
      throw new Error(`token answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    const parsed = AuthTokenResponse.parse(response.body);
    this.token = parsed.token;
    return parsed;
  }

  listDevicesRaw(token = this.token ?? undefined): Promise<HttpResult> {
    return this.http({
      method: "GET",
      url: "/api/v1/devices",
      ...(token === undefined ? {} : { token }),
    });
  }

  async listDevices(): Promise<Device[]> {
    const response = await this.listDevicesRaw();
    if (response.status !== 200) {
      throw new Error(`devices answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    return DevicesList.parse(response.body).items;
  }

  command(name: string, body: Record<string, unknown>, token = this.token): Promise<HttpResult> {
    return this.http({
      method: "POST",
      url: `/api/v1/commands/${name}`,
      body,
      ...(token === null ? {} : { token }),
    });
  }
}
