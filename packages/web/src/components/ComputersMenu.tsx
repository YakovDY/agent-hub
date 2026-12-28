import type { Machine } from "@agent-hub/contract";
import { openComputer } from "../computers/open.ts";
import { t } from "../i18n/uk.ts";
import { machineListState } from "../providers/machines.ts";
import { usePath } from "../router.ts";
import { useMachines } from "../state/machines.ts";
import { DropButton, type DropItem } from "./DropButton.tsx";
import { useNow } from "./SessionRow.tsx";

/** This computer, marked, then each linked one with its state; choosing one opens its hub. */
export function computerItems(
  machines: readonly Machine[],
  now: number,
  open: (machine: Machine) => void,
): DropItem[] {
  return [
    { label: t("computers.this"), disabled: true },
    ...machines.map((machine) => ({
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
  if (items.length === 0) return null;
  return (
    <DropButton
      className="computers-menu"
      menuText={t("computers.menu")}
      menuLabel={t("computers.menu")}
      items={computerItems(items, now, (machine) => void openComputer(machine, path, phone))}
    />
  );
}
