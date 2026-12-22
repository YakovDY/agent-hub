import { machineSessionText, type ProjectMachine } from "../providers/machines.ts";
import { useNow } from "./SessionRow.tsx";

/**
 * FB-83: why another computer's session or project offers no controls now (offline, outdated,
 * revoked); nothing while it can be controlled.
 */
export function MachineStateLine({
  machine,
  reason = null,
}: {
  machine: ProjectMachine;
  /** The session's `steer.reason`, or the launch's `reasonCode`. */
  reason?: string | null | undefined;
}) {
  const now = useNow(15_000);
  const text = machineSessionText(machine, now, reason);
  return text === null ? null : <p className="muted small machine-state-line">{text}</p>;
}
