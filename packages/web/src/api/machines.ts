import {
  CommandNames,
  DevicesAnswerPairRequestAccepted,
  MachineDiscovery,
  MachineList,
  MachinesCancelPairingAccepted,
  MachinesPairAccepted,
  MachinesReconnectAccepted,
  MachinesRemoveAccepted,
  MachinesRenameAccepted,
  PairRequestList,
  RemoteAccess,
  RemoteDisableAccepted,
  RemoteEnableAccepted,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** FB-83/FB-99: the other computers, the requests to pair and this hub's own address. */

export function getMachines(token: string): Promise<MachineList> {
  return requestJson("/api/v1/machines", { token, schema: MachineList });
}

/** Asks up to 50 computers on four ports, 8 questions at once and 2.5 s each: a minute at worst. */
export function discoverMachines(token: string, signal?: AbortSignal): Promise<MachineDiscovery> {
  return requestJson("/api/v1/machines/discover", {
    token,
    schema: MachineDiscovery,
    timeoutMs: 90_000,
    ...(signal ? { signal } : {}),
  });
}

export async function pairMachine(
  token: string,
  target: { origin: string } | { link: string },
): Promise<MachinesPairAccepted["result"]> {
  const { result } = await sendCommand(CommandNames.machinesPair, target, {
    token,
    schema: MachinesPairAccepted,
  });
  return result;
}

export async function cancelMachinePairing(token: string, pairingId: string): Promise<void> {
  await sendCommand(
    CommandNames.machinesCancelPairing,
    { pairingId },
    { token, schema: MachinesCancelPairingAccepted },
  );
}

export async function renameMachine(token: string, id: string, label: string) {
  const { result } = await sendCommand(
    CommandNames.machinesRename,
    { id, label },
    { token, schema: MachinesRenameAccepted },
  );
  return result.machine;
}

export async function reconnectMachine(token: string, id: string) {
  const { result } = await sendCommand(
    CommandNames.machinesReconnect,
    { id },
    { token, schema: MachinesReconnectAccepted },
  );
  return result.machine;
}

/** `revoked` false: the other hub was not reached and still lists this one. */
export async function removeMachine(token: string, id: string): Promise<{ revoked: boolean }> {
  const { result } = await sendCommand(
    CommandNames.machinesRemove,
    { id },
    { token, schema: MachinesRemoveAccepted },
  );
  return result;
}

export function getPairRequests(token: string): Promise<PairRequestList> {
  return requestJson("/api/v1/pair/requests", { token, schema: PairRequestList });
}

export async function answerPairRequest(
  token: string,
  requestId: string,
  accept: boolean,
): Promise<void> {
  await sendCommand(
    CommandNames.devicesAnswerPairRequest,
    { requestId, accept },
    { token, schema: DevicesAnswerPairRequestAccepted },
  );
}

export function getRemoteAccess(token: string): Promise<RemoteAccess> {
  return requestJson("/api/v1/remote", { token, schema: RemoteAccess });
}

export async function setRemoteAccess(token: string, on: boolean): Promise<RemoteAccess> {
  const { result } = await sendCommand(
    on ? CommandNames.remoteEnable : CommandNames.remoteDisable,
    {},
    { token, schema: on ? RemoteEnableAccepted : RemoteDisableAccepted, timeoutMs: 60_000 },
  );
  return result.remote;
}
