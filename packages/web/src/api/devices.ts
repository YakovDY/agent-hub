import {
  AuthChallengeResponse,
  AuthTokenResponse,
  CommandNames,
  type Device,
  DevicesCreatePairingCodeAccepted,
  DevicesList,
  DevicesRevokeAccepted,
  type FormFactor,
  type PairingCode,
  type PairingTarget,
  PairResponse,
  type PublicKeyJwk,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** `POST /api/v1/pair`: redeem a one-time code for this browser's public key. */
export async function pairDevice(body: {
  code: string;
  name: string;
  publicKey: PublicKeyJwk;
  formFactor?: FormFactor;
}): Promise<Device> {
  const { device } = await requestJson("/api/v1/pair", { body, schema: PairResponse });
  return device;
}

export function requestChallenge(deviceId: string): Promise<AuthChallengeResponse> {
  return requestJson("/api/v1/auth/challenge", {
    body: { deviceId },
    schema: AuthChallengeResponse,
  });
}

export function requestToken(body: {
  deviceId: string;
  nonce: string;
  signature: string;
}): Promise<AuthTokenResponse> {
  return requestJson("/api/v1/auth/token", { body, schema: AuthTokenResponse });
}

export async function listDevices(token: string): Promise<Device[]> {
  const { items } = await requestJson("/api/v1/devices", { token, schema: DevicesList });
  return items;
}

/** `target: "remote"` makes a link for the tunnel origin; `formFactor: "phone"` picks `/m/pair`. */
export async function createPairingCode(
  token: string,
  options: { target?: PairingTarget; formFactor?: FormFactor } = {},
): Promise<PairingCode> {
  const { result } = await sendCommand(
    CommandNames.devicesCreatePairingCode,
    {
      ...(options.target === undefined ? {} : { target: options.target }),
      ...(options.formFactor === undefined ? {} : { formFactor: options.formFactor }),
    },
    { token, schema: DevicesCreatePairingCodeAccepted },
  );
  return result;
}

export async function revokeDevice(token: string, deviceId: string): Promise<void> {
  await sendCommand(
    CommandNames.devicesRevoke,
    { deviceId },
    { token, schema: DevicesRevokeAccepted },
  );
}
