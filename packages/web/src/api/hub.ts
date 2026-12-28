import { CommandNames, HubConfigureAccepted } from "@agent-hub/contract";
import { sendCommand } from "./client.ts";

/** `hub.configure` (FB-126): this computer's name; empty: the system's host name. */
export async function configureHub(token: string, deviceName: string): Promise<void> {
  await sendCommand(
    CommandNames.hubConfigure,
    { deviceName },
    { token, schema: HubConfigureAccepted },
  );
}
