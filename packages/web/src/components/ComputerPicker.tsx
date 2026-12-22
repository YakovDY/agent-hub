import { CORE_PROJECTS_FEATURE, type Machine } from "@agent-hub/contract";
import { useId } from "react";
import { t } from "../i18n/uk.ts";
import { machineStateText } from "../providers/machines.ts";

/** Why a computer cannot take a project now (FB-104); null when it can be chosen. */
export function computerBlockedText(machine: Machine, now: number): string | null {
  if (machine.link === "online") {
    return machine.features && !machine.features.includes(CORE_PROJECTS_FEATURE)
      ? t("machines.state.outdated", { name: machine.label })
      : null;
  }
  return machineStateText(machine, now) ?? t("machines.connecting");
}

/**
 * FB-104: the computer the project is on: this one first, then the paired ones, names in full.
 * One that cannot be used is listed, disabled, with its reason.
 */
export function ComputerPicker({
  machines,
  value,
  now,
  onChange,
}: {
  machines: readonly Machine[];
  /** A machine id; null: this computer. */
  value: string | null;
  now: number;
  onChange: (id: string | null) => void;
}) {
  const name = useId();
  return (
    <fieldset className="computers">
      <legend>{t("projects.computer")}</legend>
      <label className="computer">
        <input type="radio" name={name} checked={value === null} onChange={() => onChange(null)} />
        <span>{t("projects.thisComputer")}</span>
      </label>
      {machines.map((machine) => {
        const blocked = computerBlockedText(machine, now);
        return (
          <label key={machine.id} className="computer" data-machine-id={machine.id}>
            <input
              type="radio"
              name={name}
              checked={value === machine.id}
              disabled={blocked !== null}
              onChange={() => onChange(machine.id)}
            />
            <span>
              {machine.label}
              {blocked !== null && <span className="muted small computer-why">{blocked}</span>}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
