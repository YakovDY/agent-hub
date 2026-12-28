import {
  CORE_GATEWAY_FEATURE,
  type Machine,
  type MachinePairing,
  type ReachableComputer,
} from "@agent-hub/contract";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { requestMachineRights } from "../api/machines.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { openComputer } from "../computers/open.ts";
import { t } from "../i18n/uk.ts";
import { loadMachines } from "../machines-wiring.ts";
import { isPhonePath } from "../phone/routes.ts";
import { machineListState, machineTime } from "../providers/machines.ts";
import { usePath } from "../router.ts";
import { machinesStore, useMachines } from "../state/machines.ts";
import { AddMachineDialog, machineFailureText } from "./AddMachineDialog.tsx";
import { DropButton } from "./DropButton.tsx";
import { RemoteAccessSection } from "./RemoteAccessSection.tsx";
import { useNow } from "./SessionRow.tsx";
import { SettingsCard } from "./SettingsCard.tsx";
import { RIGHT_WAIT_MS } from "./use-project-right.ts";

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

/** The computers on the way to this one, by the names this hub gave them. */
export function viaNames(machine: Machine, machines: readonly Machine[]): string | null {
  const names = (machine.via ?? []).map(
    (id) => machines.find((one) => one.id === id)?.label ?? t("machines.unnamed"),
  );
  return names.length === 0 ? null : names.join(", ");
}

/** Its hub knows the road and has not let this one use it. */
export function mayAskGateway(machine: Machine): boolean {
  return (
    machine.link === "online" &&
    machine.gateway === false &&
    machine.features?.includes(CORE_GATEWAY_FEATURE) === true
  );
}

export function MachineRow({
  machine,
  via = null,
  asked = false,
  onAskGateway,
  onOpen,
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
  /** FB-116: "через <name>". */
  via?: string | null;
  /** FB-116: the road was asked for and its answer is waited for. */
  asked?: boolean;
  onAskGateway?: () => void;
  /** FB-116: to the page of that computer's hub. */
  onOpen?: () => void;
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
        {via !== null && <div className="small">{t("machines.via", { name: via })}</div>}
        <div className="muted small">{details(machine, now)}</div>
        {machine.link === "unpaired" && <div className="small">{t("machines.unpairedHint")}</div>}
        {asked && machine.gateway !== true && (
          <div className="small" role="status">
            {t("machines.gatewayAsked", { name: machine.label })}
          </div>
        )}
        {machine.origin !== "" && (
          <div className="muted small machine-origin">{machine.origin}</div>
        )}
      </div>
      <DropButton
        className="row-menu"
        menuLabel={t("machines.actions", { name: machine.label })}
        items={[
          ...(onOpen
            ? [{ label: t("computers.open"), disabled: !machine.pageOrigin, onClick: onOpen }]
            : []),
          { label: t("machines.rename"), onClick: onStartRename },
          // A withdrawn key never works again: only adding the computer anew helps.
          ...(machine.link === "unpaired"
            ? []
            : [{ label: t("machines.reconnect"), onClick: onReconnect }]),
          ...(onAskGateway && !asked && mayAskGateway(machine)
            ? [{ label: t("machines.askGateway"), onClick: onAskGateway }]
            : []),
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

/** FB-116: a computer a linked one knows and this hub does not have yet. */
export function ReachableRow({
  computer,
  via,
  now,
  onAdd,
}: {
  computer: ReachableComputer;
  via: string;
  now: number;
  onAdd: () => void;
}) {
  return (
    <li data-core-id={computer.coreId}>
      <div className="machine-main">
        <strong className="machine-name">{computer.label}</strong>
        <div className="small">{t("machines.via", { name: via })}</div>
        <div className="muted small">
          {machineListState(
            { link: computer.link, since: new Date(now).toISOString(), label: computer.label },
            now,
          )}
        </div>
      </div>
      <DropButton
        className="row-menu"
        menuLabel={t("machines.actions", { name: computer.label })}
        items={[{ label: t("machines.reachable.add"), onClick: onAdd }]}
      />
    </li>
  );
}

/**
 * Settings "Комп'ютери" (FB-83/FB-99), desktop and phone: the other computers, adding one, and
 * this hub's own address for them. Nothing is drawn for a core without machines.
 */
export function MachinesCard() {
  const { support, items, pairings, reachable, failed } = useMachines();
  const path = usePath();
  const { epoch } = useRoster();
  const now = useNow(15_000);
  // `true`: the search; else the computer to add through a linked one.
  const [adding, setAdding] = useState<boolean | { via: string; coreId: string }>(false);
  // FB-116: machine id to when the road was asked for.
  const [asked, setAsked] = useState<Readonly<Record<string, number>>>({});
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
  const offered = reachable.filter((one) => !waiting.some((p) => p.coreId === one.coreId));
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
              via={viaNames(machine, items)}
              onOpen={() => void openComputer(machine, path, isPhonePath(path))}
              asked={now - (asked[machine.id] ?? Number.NEGATIVE_INFINITY) < RIGHT_WAIT_MS}
              onAskGateway={() =>
                run(async () => {
                  await session.authed((token) =>
                    requestMachineRights(token, machine.id, "gateway"),
                  );
                  setAsked((all) => ({ ...all, [machine.id]: Date.now() }));
                })
              }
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
          {adding === false &&
            waiting.map((pairing) => (
              <PairingRow
                key={pairing.pairingId}
                pairing={pairing}
                onCancel={() => run(() => machinesStore.cancelPairing(pairing.pairingId))}
              />
            ))}
        </ul>
      )}
      {offered.length > 0 && (
        <>
          <h3 className="machines-reachable">{t("machines.reachable")}</h3>
          <ul className="machines">
            {offered.map((computer) => (
              <ReachableRow
                key={computer.coreId}
                computer={computer}
                via={items.find((one) => one.id === computer.via)?.label ?? t("machines.unnamed")}
                now={now}
                onAdd={() => setAdding({ via: computer.via, coreId: computer.coreId })}
              />
            ))}
          </ul>
        </>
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
      {adding !== false && (
        <AddMachineDialog
          {...(adding === true ? {} : { through: adding })}
          onClose={() => setAdding(false)}
          returnFocus={() => add.current}
        />
      )}
      <RemoteAccessSection />
    </SettingsCard>
  );
}
