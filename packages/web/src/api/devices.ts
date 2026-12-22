import { deviceAuthApi } from "@agent-hub/client/internal";
import {
  CommandNames,
  type Device,
  DevicesCreatePairingCodeAccepted,
  DevicesList,
  DevicesRevokeAccepted,
  type FormFactor,
  type PairingCode,
  type PairingTarget,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

export const { pairDevice, requestChallenge, requestToken } = deviceAuthApi();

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
