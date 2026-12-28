import {
  type DiscoveredHub,
  ErrorCodes,
  type Machine,
  type MachineDiscovery,
  type MachinePairing,
} from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { discoverMachines, type PairTarget } from "../api/machines.ts";
import { session } from "../auth/session.ts";
import { messages, type PlainKey, t } from "../i18n/uk.ts";
import { machinesStore, useMachines } from "../state/machines.ts";
import { Modal } from "./Modal.tsx";
import { CodeDigits } from "./PairRequestDialog.tsx";

/** A refusal in words, without codes; `machine_pairing_refused` carries the other hub's reason. */
export function machineErrorText(code: string, details?: Record<string, unknown>): string {
  const inner = code === ErrorCodes.machinePairingRefused ? details?.code : undefined;
  for (const candidate of [inner, code]) {
    if (typeof candidate !== "string") continue;
    const key = `machines.error.${candidate}`;
    if (Object.hasOwn(messages, key)) return t(key as PlainKey);
  }
  return t("machines.error.generic");
}

export function machineFailureText(error: unknown): string {
  if (error instanceof ApiError) return machineErrorText(error.code, error.details);
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("machines.error.generic");
}

/** What the dialog shows: the choice, or how the pairing it started goes. */
export type AddStep =
  | { kind: "choose" }
  | { kind: "waiting"; pairing: MachinePairing }
  | { kind: "declined"; pairing: MachinePairing }
  | { kind: "expired"; pairing: MachinePairing }
  | { kind: "failed"; pairing: MachinePairing; text: string }
  | { kind: "done"; name: string };

/**
 * The step of the pairing `started` (null: none) from the latest list: an accepted pairing leaves
 * it and its machine is in the items; one that left without a machine was cancelled.
 */
export function addStep(
  started: MachinePairing | { machine: Machine } | null,
  pairings: readonly MachinePairing[],
  machines: readonly Machine[],
): AddStep {
  if (started === null) return { kind: "choose" };
  if ("machine" in started) return { kind: "done", name: started.machine.label };
  const pairing = pairings.find((p) => p.pairingId === started.pairingId);
  if (pairing === undefined) {
    // One reached through another has no address: it is known by its core id (FB-116).
    const machine = machines.find((m) =>
      started.coreId !== undefined
        ? m.coreId === started.coreId
        : started.origin !== "" && m.origin === started.origin,
    );
    return machine === undefined ? { kind: "choose" } : { kind: "done", name: machine.label };
  }
  if (pairing.state === "pending") return { kind: "waiting", pairing };
  if (pairing.state === "failed") {
    return { kind: "failed", pairing, text: machineErrorText(pairing.reason ?? "") };
  }
  if (pairing.state === "declined" || pairing.state === "expired") {
    return { kind: pairing.state, pairing };
  }
  // A state a newer core added.
  return { kind: "failed", pairing, text: machineErrorText("") };
}

const PROBLEMS: Record<string, PlainKey> = {
  cli_missing: "machines.dialog.problem.cli_missing",
  not_running: "machines.dialog.problem.not_running",
  unreadable: "machines.dialog.problem.unreadable",
};

const OS_NAME: Record<string, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  wsl: "WSL",
};

function hubNote(hub: DiscoveredHub): string | null {
  if (hub.known) return t("machines.dialog.known");
  if (hub.state === "outdated") return t("machines.dialog.hubOutdated");
  if (hub.state === "main_outdated") return t("machines.dialog.mainOutdated");
  return null;
}

export type Search =
  | { kind: "searching" }
  | { kind: "found"; result: MachineDiscovery }
  | { kind: "failed"; text: string };

/** What the field holds: a pairing link carries its code, anything else is the hub's address. */
export function pairTarget(text: string): { origin: string } | { link: string } {
  return text.includes("#") ? { link: text } : { origin: text };
}

/** The first step: hubs in the tailnet, computers without one, a link or an address. */
export function ChooseMachine({
  search,
  busy,
  error,
  onSearch,
  onPick,
  onLink,
}: {
  search: Search;
  busy: boolean;
  error: string | null;
  onSearch: () => void;
  onPick: (origin: string) => void;
  onLink: (link: string) => void;
}) {
  const [link, setLink] = useState("");
  const linkId = useId();
  const found = search.kind === "found" ? search.result : null;
  const problem = found?.problem ?? null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && link.trim() !== "") onLink(link.trim());
  }

  return (
    <>
      {search.kind === "searching" && (
        <p className="muted" role="status">
          {t("machines.dialog.searching")}
        </p>
      )}
      {search.kind === "failed" && (
        <p className="error" role="alert">
          {search.text}
        </p>
      )}
      {problem !== null && (
        <p className="error" role="alert">
          {t(PROBLEMS[problem] ?? "machines.dialog.searchFailed")}
        </p>
      )}
      {found !== null && found.hubs.length > 0 && (
        <>
          <h3>{t("machines.dialog.found")}</h3>
          <ul className="machine-found">
            {found.hubs.map((hub) => {
              const note = hubNote(hub);
              return (
                <li key={hub.origin}>
                  <button
                    type="button"
                    disabled={busy || note !== null}
                    onClick={() => onPick(hub.origin)}
                  >
                    <span className="machine-found-name">{hub.name}</span>
                    <span className="muted small">
                      {[
                        hub.os === null ? null : OS_NAME[hub.os],
                        t("machines.version", { version: hub.version }),
                        note,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {found !== null && found.hubs.length === 0 && problem === null && (
        <p className="muted">{t("machines.dialog.none")}</p>
      )}
      {found !== null && found.silent.length > 0 && (
        <div className="machine-silent muted small">
          <h3>{t("machines.dialog.silent")}</h3>
          <ul>
            {found.silent.map((computer) => (
              <li key={`${computer.name}/${computer.os}`}>
                {computer.name} · {OS_NAME[computer.os] ?? computer.os}
              </li>
            ))}
          </ul>
          <p>{t("machines.dialog.silentHint")}</p>
        </div>
      )}
      {search.kind !== "searching" && (
        <p>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onSearch}>
            {t("machines.dialog.again")}
          </button>
        </p>
      )}
      <form className="machine-link" onSubmit={submit}>
        <label htmlFor={linkId}>{t("machines.dialog.link")}</label>
        <div className="inline">
          <input
            id={linkId}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
          />
          <button type="submit" disabled={busy || link.trim() === ""}>
            {t("machines.dialog.linkAdd")}
          </button>
        </div>
        <p className="muted small">{t("machines.dialog.linkHint")}</p>
      </form>
      {busy && (
        <p className="muted" role="status">
          {t("machines.dialog.starting")}
        </p>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The steps after the choice: the code to compare, and how it ended. */
export function PairingProgress({
  step,
  onCancel,
  onRetry,
  onClose,
}: {
  step: Exclude<AddStep, { kind: "choose" }>;
  onCancel: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  if (step.kind === "done") {
    return (
      <>
        <p role="status">{t("machines.dialog.done", { name: step.name })}</p>
        <div className="hub-modal-actions">
          <button type="button" className="btn-primary" onClick={onClose}>
            {t("machines.dialog.close")}
          </button>
        </div>
      </>
    );
  }
  if (step.kind === "waiting") {
    return (
      <>
        <p>{t("machines.dialog.confirmThere", { name: step.pairing.label })}</p>
        <CodeDigits code={step.pairing.code} />
        <p className="muted small" role="status">
          {t("machines.dialog.waiting")}
        </p>
        <div className="hub-modal-actions">
          <button type="button" className="btn-ghost" onClick={onCancel}>
            {t("machines.cancel")}
          </button>
        </div>
      </>
    );
  }
  const text =
    step.kind === "declined"
      ? t("machines.dialog.declined", { name: step.pairing.label })
      : step.kind === "expired"
        ? t("machines.dialog.expired")
        : step.text;
  return (
    <>
      <p className="error" role="alert">
        {text}
      </p>
      <div className="hub-modal-actions">
        <button type="button" className="btn-ghost" onClick={onClose}>
          {t("machines.dialog.close")}
        </button>
        <button type="button" className="btn-primary" onClick={onRetry}>
          {t("machines.dialog.retry")}
        </button>
      </div>
    </>
  );
}

/** The steps before the code when the computer is chosen already (FB-116). */
export function StartingThrough({
  busy,
  error,
  onRetry,
  onClose,
}: {
  busy: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
}) {
  if (busy || error === null) {
    return (
      <p className="muted" role="status">
        {t("machines.dialog.starting")}
      </p>
    );
  }
  return (
    <>
      <p className="error" role="alert">
        {error}
      </p>
      <div className="hub-modal-actions">
        <button type="button" className="btn-ghost" onClick={onClose}>
          {t("machines.dialog.close")}
        </button>
        <button type="button" className="btn-primary" onClick={onRetry}>
          {t("machines.dialog.retry")}
        </button>
      </div>
    </>
  );
}

/**
 * "Додати комп'ютер": finds a hub, shows the code and waits for the other hub's user. With
 * `through` (FB-116) the computer is known already and the pairing starts at once.
 */
export function AddMachineDialog({
  through,
  onClose,
  returnFocus,
}: {
  through?: { via: string; coreId: string };
  onClose: () => void;
  returnFocus?: () => HTMLElement | null;
}) {
  const titleId = useId();
  const { items, pairings } = useMachines();
  const [search, setSearch] = useState<Search>({ kind: "searching" });
  const [started, setStarted] = useState<MachinePairing | { machine: Machine } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const closed = useRef(new AbortController());
  const step = addStep(started, pairings, items);

  // The pressed button leaves with its step: the focus goes to the title, not out of the dialog.
  const shownStep = useRef(step.kind);
  useEffect(() => {
    if (shownStep.current === step.kind) return;
    shownStep.current = step.kind;
    document.getElementById(titleId)?.focus();
  }, [step.kind, titleId]);

  const look = useCallback(() => {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    setSearch({ kind: "searching" });
    session
      .authed((token) => discoverMachines(token, abort.signal))
      .then((result) => !abort.signal.aborted && setSearch({ kind: "found", result }))
      .catch((failure) => {
        if (!abort.signal.aborted) {
          setSearch({ kind: "failed", text: machineFailureText(failure) });
        }
      });
  }, []);

  const begun = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per dialog; `start` is new on every render
  useEffect(() => {
    if (through === undefined) {
      look();
      return () => running.current?.abort();
    }
    if (!begun.current) start(through);
    begun.current = true;
  }, [look]);

  function start(target: PairTarget) {
    setBusy(true);
    setError(null);
    machinesStore
      .pair(target, closed.current.signal)
      .then(({ machine, pairing }) => setStarted(pairing ?? (machine ? { machine } : null)))
      .catch((failure) => setError(machineFailureText(failure)))
      .finally(() => setBusy(false));
  }

  /** Drops the pairing that waits or ended without a machine. */
  function drop() {
    if (started !== null && !("machine" in started) && step.kind !== "done") {
      void machinesStore.cancelPairing(started.pairingId).catch(() => {});
    }
    setStarted(null);
  }

  function close() {
    closed.current.abort();
    drop();
    onClose();
  }

  return (
    <Modal
      labelledBy={titleId}
      className="machine-add"
      initialFocus="h2"
      onEscape={close}
      {...(returnFocus ? { returnFocus } : {})}
    >
      <div className="hub-modal-head">
        <h2 id={titleId} className="hub-modal-title" tabIndex={-1}>
          {t("machines.dialog.title")}
        </h2>
        <button
          type="button"
          className="btn-ghost hub-modal-x"
          aria-label={t("machines.dialog.close")}
          title={t("machines.dialog.close")}
          onClick={close}
        >
          ×
        </button>
      </div>
      {step.kind === "choose" && through !== undefined ? (
        <StartingThrough busy={busy} error={error} onRetry={() => start(through)} onClose={close} />
      ) : step.kind === "choose" ? (
        <ChooseMachine
          search={search}
          busy={busy}
          error={error}
          onSearch={look}
          onPick={(origin) => start({ origin })}
          onLink={(text) => start(pairTarget(text))}
        />
      ) : (
        <PairingProgress
          step={step}
          onCancel={through === undefined ? drop : close}
          onRetry={() => {
            drop();
            if (through !== undefined) start(through);
          }}
          onClose={close}
        />
      )}
    </Modal>
  );
}
