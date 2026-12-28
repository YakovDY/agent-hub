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
