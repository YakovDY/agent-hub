/** The three calls that need no token: pairing and the two steps of signing in. */
import {
  AuthChallengeResponse,
  AuthTokenResponse,
  type Device,
  type FormFactor,
  PairResponse,
  type PublicKeyJwk,
} from "@agent-hub/contract";
import { requestJson, type Transport } from "./client.ts";
import type { OnUnknown } from "./tolerant.ts";

export interface DeviceAuthApi {
  /** `POST /api/v1/pair`: redeem a one-time code for this client's public key. */
  pairDevice(body: {
    code: string;
    name: string;
    publicKey: PublicKeyJwk;
    formFactor?: FormFactor;
  }): Promise<Device>;
  requestChallenge(deviceId: string): Promise<AuthChallengeResponse>;
  requestToken(body: {
    deviceId: string;
    nonce: string;
    signature: string;
  }): Promise<AuthTokenResponse>;
}

/** The calls of one core; without `transport`, of the page's own address. */
export function deviceAuthApi(
  transport: Transport & { onUnknown?: OnUnknown } = {},
): DeviceAuthApi {
  return {
    async pairDevice(body) {
      const { device } = await requestJson("/api/v1/pair", {
        ...transport,
        body,
        schema: PairResponse,
      });
      return device;
    },
    requestChallenge(deviceId) {
      return requestJson("/api/v1/auth/challenge", {
        ...transport,
        body: { deviceId },
        schema: AuthChallengeResponse,
      });
    },
    requestToken(body) {
      return requestJson("/api/v1/auth/token", {
        ...transport,
        body,
        schema: AuthTokenResponse,
      });
    },
  };
}
