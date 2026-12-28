import { machineStateText, type ProjectMachine } from "../providers/machines.ts";
import { useMachines } from "../state/machines.ts";
import { OsIcon } from "./OsIcon.tsx";

/**
 * FB-83: "· ПК" after a project's name. Draws nothing for this hub's own projects, so a page with
 * no computer connected is unchanged.
 */
export function MachineLabel({ machine }: { machine: ProjectMachine | null | undefined }) {
  if (!machine?.label) return null;
  return (
    <span className="machine-label">
      {" · "}
      <MachineOsIcon machine={machine} />
      {machine.label}
    </span>
  );
}

/** FB-125: the computer's system; the hub keeps it while the computer is away. */
export function MachineOsIcon({ machine }: { machine: ProjectMachine }) {
  const kept = useMachines().items.find((one) => one.id === machine.id)?.os;
  return <OsIcon os={machine.status?.os ?? kept} />;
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
