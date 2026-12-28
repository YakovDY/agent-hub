import type { CoreOs, Machine } from "@agent-hub/contract";
import { useRoster } from "../app-state.ts";
import { openComputer } from "../computers/open.ts";
import { t } from "../i18n/uk.ts";
import { machineListState } from "../providers/machines.ts";
import { usePath } from "../router.ts";
import { useMachines } from "../state/machines.ts";
import { DropButton, type DropItem } from "./DropButton.tsx";
import { OsIcon } from "./OsIcon.tsx";
import { useNow } from "./SessionRow.tsx";

/** This computer, marked, then each linked one with its state; choosing one opens its hub. */
export function computerItems(
  machines: readonly Machine[],
  now: number,
  open: (machine: Machine) => void,
  here: { name: string | null; os: CoreOs | null } = { name: null, os: null },
): DropItem[] {
  return [
    {
      label: here.name ? `${here.name} · ${t("computers.this")}` : t("computers.this"),
      icon: <OsIcon os={here.os} />,
      disabled: true,
    },
    ...machines.map((machine) => ({
      icon: <OsIcon os={machine.os} />,
      label: `${machine.label} · ${
        machine.pageOrigin ? machineListState(machine, now) : t("computers.noAddress")
      }`,
      disabled: !machine.pageOrigin,
      onClick: () => open(machine),
    })),
  ];
}

/**
 * FB-116: "Відкрити на «name»" in the tools of a session that belongs to another computer: the
 * same session on that hub.
 */
export function OpenSessionThere({ sessionId, phone }: { sessionId: string; phone?: boolean }) {
  const { items } = useMachines();
  const path = usePath();
  const machine = items.find((one) => sessionId.startsWith(`${one.id}:`));
  if (!machine) return null;
  return (
    <p className="rename-item">
      <button
        type="button"
        className="link-button"
        disabled={!machine.pageOrigin}
        onClick={() => void openComputer(machine, path, phone === true)}
      >
        {t("computers.openOn", { name: machine.label })}
      </button>
    </p>
  );
}

/** FB-116: the header menu "Комп'ютери"; nothing until a computer is linked. */
export function ComputersMenu({ phone = false }: { phone?: boolean }) {
  const { items } = useMachines();
  const path = usePath();
  const now = useNow(15_000);
  const { deviceName: name, coreOs: os } = useRoster();
  if (items.length === 0) return null;
  return (
    <DropButton
      className="computers-menu"
      menuText={
        <>
          <OsIcon os={os} />
          <span className="computers-name">{name ?? t("computers.menu")}</span>
        </>
      }
      menuLabel={name ? `${t("computers.menu")}: ${name}` : t("computers.menu")}
      items={computerItems(items, now, (machine) => void openComputer(machine, path, phone), {
        name,
        os,
      })}
    />
  );
}
