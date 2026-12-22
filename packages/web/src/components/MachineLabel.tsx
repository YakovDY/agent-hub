import { machineStateText, type ProjectMachine } from "../providers/machines.ts";

/**
 * FB-83: "· ПК" after a project's name. Draws nothing for this hub's own projects, so a page with
 * no computer connected is unchanged.
 */
export function MachineLabel({ machine }: { machine: ProjectMachine | null | undefined }) {
  if (!machine?.label) return null;
  return <span className="machine-label"> · {machine.label}</span>;
}

/** The link state under a group header: nothing while online or for a short loss. */
export function MachineState({
  machine,
  now,
}: {
  machine: ProjectMachine | null | undefined;
  now: number;
}) {
  const text = machineStateText(machine ?? null, now);
  return text === null ? null : <span className="machine-state muted small">{text}</span>;
}
