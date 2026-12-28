import {
  CommandNames,
  type DeviceRight,
  DevicesAnswerPairRequestAccepted,
  DevicesSetRightsAccepted,
  FolderListing,
  MachineDiscovery,
  MachineList,
  MachinesCancelPairingAccepted,
  MachinesOpenAccepted,
  MachinesPairAccepted,
  MachinesReconnectAccepted,
  MachinesRegisterProjectAccepted,
  MachinesRemoveAccepted,
  MachinesRenameAccepted,
  MachinesRequestRightsAccepted,
  PairRequestList,
  type Project,
  RemoteAccess,
  RemoteDisableAccepted,
  RemoteEnableAccepted,
  type SlimeShape,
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

/** Whom to pair with: an address, a pairing link, or a computer a linked one knows (FB-116). */
export type PairTarget = { origin: string } | { link: string } | { via: string; coreId: string };

export async function pairMachine(
  token: string,
  target: PairTarget,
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
  /** The rights the dialog named (FB-104): only these are granted. */
  rights?: readonly DeviceRight[],
): Promise<void> {
  await sendCommand(
    CommandNames.devicesAnswerPairRequest,
    { requestId, accept, ...(accept && rights?.length ? { rights } : {}) },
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

/** `devices.setRights` (FB-104): replaces what a paired hub may do beyond its role. */
export async function setDeviceRights(
  token: string,
  deviceId: string,
  rights: readonly DeviceRight[],
): Promise<void> {
  await sendCommand(
    CommandNames.devicesSetRights,
    { deviceId, rights },
    { token, schema: DevicesSetRightsAccepted },
  );
}

/** Above the core's limit for the other computer's answer. */
const THERE_TIMEOUT_MS = 20_000;

/** The folders of another computer (FB-104); no `path`: its home, an empty one: its drives. */
export function listMachineFolders(
  token: string,
  id: string,
  path: string | undefined,
  hidden: boolean,
): Promise<FolderListing> {
  const query = new URLSearchParams();
  if (path !== undefined) query.set("path", path);
  if (hidden) query.set("hidden", "1");
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return requestJson(`/api/v1/machines/${encodeURIComponent(id)}/folders${suffix}`, {
    token,
    schema: FolderListing,
    timeoutMs: THERE_TIMEOUT_MS,
  });
}

export async function registerMachineProject(
  token: string,
  input: { id: string; path: string; name?: string; color?: string; shape?: SlimeShape },
): Promise<Project> {
  const { result } = await sendCommand(CommandNames.machinesRegisterProject, input, {
    token,
    schema: MachinesRegisterProjectAccepted,
    timeoutMs: THERE_TIMEOUT_MS,
  });
  return result.project;
}

/** Asks the user of that computer to allow folders and projects, or the road through it. */
export async function requestMachineRights(
  token: string,
  id: string,
  right: DeviceRight = "projects",
): Promise<void> {
  await sendCommand(
    CommandNames.machinesRequestRights,
    { id, rights: [right] },
    { token, schema: MachinesRequestRightsAccepted, timeoutMs: THERE_TIMEOUT_MS },
  );
}

/** Where to open the page of that computer at `path` (FB-116); may carry a one-time code. */
export async function openMachine(token: string, id: string, path: string): Promise<string> {
  const { result } = await sendCommand(
    CommandNames.machinesOpen,
    { id, path },
    { token, schema: MachinesOpenAccepted, timeoutMs: THERE_TIMEOUT_MS },
  );
  return result.url;
}
