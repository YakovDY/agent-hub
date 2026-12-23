import {
  CommandNames,
  UpdateStatus,
  UpdatesCheckAccepted,
  UpdatesConfigureAccepted,
  UpdatesInstallAccepted,
  UpdatesRollbackAccepted,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** `GET /api/v1/updates` (FB-64): the hub's update state. An old core answers 404. */
export function getUpdates(token: string): Promise<UpdateStatus> {
  return requestJson("/api/v1/updates", { token, schema: UpdateStatus });
}

/**
 * `updates.check`: looks for a newer version now. The answer comes when the check itself is done
 * (two requests of at most 60 s each); a download that follows is told by `updates.changed`.
 */
export async function checkUpdates(token: string): Promise<UpdateStatus> {
  const { result } = await sendCommand(
    CommandNames.updatesCheck,
    {},
    { token, schema: UpdatesCheckAccepted, timeoutMs: 130_000 },
  );
  return result.updates;
}

/** `updates.install`: `acceptSettings` only after the user saw what changes outside the hub. */
export async function installUpdate(
  token: string,
  version: string,
  acceptSettings: boolean,
): Promise<UpdateStatus> {
  const { result } = await sendCommand(
    CommandNames.updatesInstall,
    { version, ...(acceptSettings ? { acceptSettings: true } : {}) },
    { token, schema: UpdatesInstallAccepted },
  );
  return result.updates;
}

/** `updates.rollback`: `acceptDataLoss` only after the user was told what is lost. */
export async function rollbackUpdate(
  token: string,
  version: string,
  acceptDataLoss: boolean,
  acceptSettings = false,
): Promise<UpdateStatus> {
  const { result } = await sendCommand(
    CommandNames.updatesRollback,
    {
      version,
      ...(acceptDataLoss ? { acceptDataLoss: true } : {}),
      ...(acceptSettings ? { acceptSettings: true } : {}),
    },
    { token, schema: UpdatesRollbackAccepted },
  );
  return result.updates;
}

/** `updates.configure` (FB-108): install a downloaded version by itself while the hub is free. */
export async function configureUpdates(token: string, autoInstall: boolean): Promise<UpdateStatus> {
  const { result } = await sendCommand(
    CommandNames.updatesConfigure,
    { autoInstall },
    { token, schema: UpdatesConfigureAccepted },
  );
  return result.updates;
}
