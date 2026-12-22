import type { Machine, MachinePairing } from "@agent-hub/contract";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useRoster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { loadMachines } from "../machines-wiring.ts";
import { machineStateText, machineTime } from "../providers/machines.ts";
import { machinesStore, useMachines } from "../state/machines.ts";
import { AddMachineDialog, machineFailureText } from "./AddMachineDialog.tsx";
import { DropButton } from "./DropButton.tsx";
import { RemoteAccessSection } from "./RemoteAccessSection.tsx";
import { useNow } from "./SessionRow.tsx";
import { SettingsCard } from "./SettingsCard.tsx";

/** The state line of a computer in the list: it always says something. */
export function machineListState(machine: Machine, now: number): string {
  if (machine.link === "online") return t("machines.online");
  return machineStateText(machine, now) ?? t("machines.connecting");
}

function details(machine: Machine, now: number): string {
  return [
    machine.version === null ? null : t("machines.version", { version: machine.version }),
    machine.link === "online"
      ? null
      : machine.lastSeenAt === null
        ? t("machines.neverSeen")
        : t("machines.lastSeen", { time: machineTime(machine.lastSeenAt, now) }),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MachineRow({
  machine,
  now,
  renaming,
  onRename,
  onStartRename,
  onEndRename,
  onReconnect,
  onRemove,
}: {
  machine: Machine;
  now: number;
  renaming: boolean;
  onRename: (label: string) => void;
  onStartRename: () => void;
  onEndRename: () => void;
  onReconnect: () => void;
  onRemove: () => void;
}) {
  const [label, setLabel] = useState(machine.label);
  const row = useRef<HTMLLIElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const was = useRef(renaming);

  // Focus follows the swap: into the field, and back to the row's menu when it closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the field takes the name as it is when it opens
  useEffect(() => {
    if (renaming) {
      setLabel(machine.label);
      input.current?.focus();
    } else if (was.current) {
      row.current?.querySelector<HTMLElement>(".dropbutton-caret")?.focus();
    }
    was.current = renaming;
  }, [renaming]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (label.trim() !== "") onRename(label.trim());
  }

  return (
    <li ref={row} data-machine-id={machine.id} data-link={machine.link}>
      <div className="machine-main">
        {renaming ? (
          <form
            className="inline"
            onSubmit={submit}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onEndRename();
              }
            }}
          >
            <input
              ref={input}
              aria-label={t("machines.name")}
              value={label}
              maxLength={64}
              onChange={(e) => setLabel(e.target.value)}
            />
            <button type="submit">{t("machines.save")}</button>
            <button type="button" className="btn-ghost" onClick={onEndRename}>
              {t("machines.cancel")}
            </button>
          </form>
        ) : (
          <strong className="machine-name">{machine.label}</strong>
        )}
        <div className="small">{machineListState(machine, now)}</div>
        <div className="muted small">{details(machine, now)}</div>
        {machine.link === "unpaired" && <div className="small">{t("machines.unpairedHint")}</div>}
        <div className="muted small machine-origin">{machine.origin}</div>
      </div>
      <DropButton
        className="row-menu"
        menuLabel={t("machines.actions", { name: machine.label })}
        items={[
          { label: t("machines.rename"), onClick: onStartRename },
          // A withdrawn key never works again: only adding the computer anew helps.
          ...(machine.link === "unpaired"
            ? []
            : [{ label: t("machines.reconnect"), onClick: onReconnect }]),
          { label: t("machines.remove"), separatorBefore: true, onClick: onRemove },
        ]}
      />
    </li>
  );
}

function PairingRow({ pairing, onCancel }: { pairing: MachinePairing; onCancel: () => void }) {
  return (
    <li data-pairing-id={pairing.pairingId}>
      <div className="machine-main">
        <strong className="machine-name">{t("machines.pending", { name: pairing.label })}</strong>
        <div className="small">{t("machines.pendingCode", { code: pairing.code })}</div>
      </div>
      <DropButton
        className="row-menu"
        menuLabel={t("machines.actions", { name: pairing.label })}
        items={[{ label: t("machines.cancel"), onClick: onCancel }]}
      />
    </li>
  );
}

/**
 * Settings "Комп'ютери" (FB-83/FB-99), desktop and phone: the other computers, adding one, and
 * this hub's own address for them. Nothing is drawn for a core without machines.
 */
export function MachinesCard() {
  const { support, items, pairings, failed } = useMachines();
  const { epoch } = useRoster();
  const now = useNow(15_000);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const add = useRef<HTMLButtonElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after a core restart
  useEffect(() => {
    loadMachines();
  }, [epoch]);

  function run(action: () => Promise<unknown>) {
    setError(null);
    setNote(null);
    action().catch((failure) => setError(machineFailureText(failure)));
  }

  if (support !== "yes" && !failed) return null;
  const waiting = pairings.filter((p) => p.state === "pending");
  return (
    <SettingsCard title={t("machines.heading")}>
      {failed && <p className="error">{t("machines.loadFailed")}</p>}
      {support === "yes" && items.length === 0 && waiting.length === 0 && (
        <p className="muted">{t("machines.none")}</p>
      )}
      {(items.length > 0 || waiting.length > 0) && (
        <ul className="machines">
          {items.map((machine) => (
            <MachineRow
              key={machine.id}
              machine={machine}
              now={now}
              renaming={renaming === machine.id}
              onStartRename={() => setRenaming(machine.id)}
              onEndRename={() => setRenaming(null)}
              onRename={(label) => {
                setRenaming(null);
                run(() => machinesStore.rename(machine.id, label));
              }}
              onReconnect={() => run(() => machinesStore.reconnect(machine.id))}
              onRemove={() => {
                if (!window.confirm(t("machines.removeConfirm", { name: machine.label }))) return;
                run(async () => {
                  const { revoked } = await machinesStore.remove(machine.id);
                  if (!revoked) setNote(t("machines.notRevoked", { name: machine.label }));
                });
              }}
            />
          ))}
          {!adding &&
            waiting.map((pairing) => (
              <PairingRow
                key={pairing.pairingId}
                pairing={pairing}
                onCancel={() => run(() => machinesStore.cancelPairing(pairing.pairingId))}
              />
            ))}
        </ul>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {note !== null && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      <p>
        <button type="button" ref={add} onClick={() => setAdding(true)}>
          {t("machines.add")}
        </button>
      </p>
      {adding && (
        <AddMachineDialog onClose={() => setAdding(false)} returnFocus={() => add.current} />
      )}
      <RemoteAccessSection />
    </SettingsCard>
  );
}
