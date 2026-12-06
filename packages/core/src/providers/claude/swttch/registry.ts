/**
 * The Swttch plugin enhancer (AD-8, C6): the only reader of `swttch.registryDir` and the only
 * caller of the plugin's control route. E01 calls only its `capabilities` action; E02 story 5
 * adds `send_message` and `interrupt` through `send` (AD-40), each only while the backend's
 * last `capabilities` lists it; story 3.4 adds `answer_tool`, which also needs the entry's path
 * to name Swttch 0.39.x. FB-7 part 2 adds `activity` and `release {interrupt: false}` (a take-over
 * into the hub), which need the full pin (`pinMatches`). `start_session` and `await_turn_end`
 * are never called.
 *
 * Each scan reads every `*.json` entry, keeps the valid ones whose `workingDir` is equal to or
 * under a registered root (the roster's membership rule) and whose CLI and owner PIDs are
 * alive, and emits the full state as one `registry` signal. Entries outside every root are
 * dropped in the same scan: they reach no signal, log line, store, event or call (AD-4).
 * Control tokens stay in this adapter's memory (AD-18). Each admitted entry's backend
 * is remembered (memory only), so the signal carries one route state per entry (`ok` with the
 * listed action names, `pending`, `failing`, `missing`) and a `capabilities` result that
 * changes a route emits a signal even when health stays the same.
 *
 * Scans run on start, every `REGISTRY_RESCAN_MS`, and ~100 ms after a file event in the dir
 * (watched once it exists). One scan runs at a time. Discovery and state never wait on any of
 * it: every failure only degrades `health.swttch`.
 *
 * Health: `disabled` (config) > `absent` (dir missing, or no `*.json`) > `failing` (a dir read
 * error other than ENOENT, a file invalid on two scans in a row, an admitted entry without
 * `control`, or the last `capabilities` call of a current backend failed) > `ok`.
 */
import { createHash } from "node:crypto";
import { watch as fsWatch } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Health, toTime } from "@agent-hub/contract";
import { SWTTCH_HOLDER_OWNER_PREFIX, SWTTCH_PINNED_ACTIONS } from "@agent-hub/contract/host";
import {
  type Clock,
  type Stamp,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "../../../domain/clock.ts";
import { Membership, type Root } from "../../../domain/membership.ts";
import type { Logger } from "../../../log.ts";
import { answerToolVersionOk } from "../attention/route-pin.ts";
import { isAlive as processIsAlive } from "../process-probe.ts";
import type { RegistryEntry, RegistryRoute, RegistrySignal } from "../signals.ts";
import { CAPABILITIES_TIMEOUT_MS, callCapabilities, type FetchFn } from "./capabilities.ts";
import {
  backendVersionOf,
  CONTROL_TIMEOUT_MS,
  type ControlRequest,
  type ControlResult,
  callControl,
} from "./control.ts";
import { parseEntry, type RegistryEntryFile } from "./entry.ts";

export const REGISTRY_RESCAN_MS = 3000;
export const REGISTRY_DEBOUNCE_MS = 100;
/** FB-7 part 2: `release` waits for the holder's turn boundary and its CLI exit before answering. */
export const RELEASE_TIMEOUT_MS = 30_000;
/** A backend whose `capabilities` call failed is asked again after this long. */
export const CAPABILITIES_RETRY_MS = 30_000;
/** One bad read is ignored (the plugin writes entries non-atomically); this many in a row fail. */
export const BAD_READS_TO_FAIL = 2;

type Swttch = Health["swttch"];

/** A backend's version and action names as last observed (FB-7 holder gate). */
export interface HolderPin {
  version: string | null;
  actions: string[];
}

function pinMatches(pin: HolderPin): boolean {
  return (
    answerToolVersionOk(pin.version) &&
    SWTTCH_PINNED_ACTIONS.every((action) => pin.actions.includes(action))
  );
}

/** File-system seam (tests use a fake). */
export interface RegistryFs {
  readDir(dir: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
  /** Watches `dir`; throws when it cannot (e.g. the dir is missing). */
  watch(dir: string, onChange: () => void, onError: () => void): { close(): void };
}

export const nodeRegistryFs: RegistryFs = {
  readDir: (dir) => readdir(dir),
  readFile: (path) => readFile(path, "utf8"),
  watch(dir, onChange, onError) {
    const watcher = fsWatch(dir, { persistent: false }, () => onChange());
    watcher.on("error", () => onError());
    return watcher;
  },
};

/** One backend's `capabilities`, as stored in `meta.swttch_capabilities` (names only). */
export interface BackendCapabilities {
  ownerPid: number;
  actions: string[];
  /** Swttch 0.39.1 reports none: null (doctor shows "unknown", OQ-E01-5). */
  version: string | null;
  checkedAt: string;
}

export interface SwttchRegistryOptions {
  enabled: boolean;
  dir: string;
  /** Registered roots, read at every scan. */
  roots: () => readonly Root[];
  onSignal: (signal: RegistrySignal) => void;
  /** The successful `capabilities` of the current backends, whenever that list changes. */
  onCapabilities?: (backends: BackendCapabilities[]) => void;
  /** FB-7: the last observed backend's `{version, actions}` (names only), when it changes. */
  onPin?: (pin: HolderPin) => void;
  /** FB-7: the persisted last pin, used while no backend is running. */
  initialPin?: HolderPin | null;
  log: Logger;
  fs?: RegistryFs;
  isAlive?: (pid: number) => boolean;
  fetch?: FetchFn;
  clock?: Clock;
  timers?: Timers;
  membership?: Membership;
  rescanMs?: number;
  debounceMs?: number;
  retryMs?: number;
  timeoutMs?: number;
  /** Timeout of a `send_message` / `interrupt` call (default 5 s). */
  controlTimeoutMs?: number;
  /** Timeout of a `release` call (default `RELEASE_TIMEOUT_MS`). */
  releaseTimeoutMs?: number;
}

/**
 * The outcome of `send`: the route's answer, or why no call was made (`missing`: no admitted
 * entry, no `control`, `capabilities` pending or the action not listed; `failing`: the
 * backend's last `capabilities` failed).
 */
export type PluginSendResult = ControlResult | { ok: false; kind: "missing" | "failing" };

/** The session a `send` is for: its entry is found by `pid` when known, else by `sessionId`. */
export interface PluginSendTarget {
  sessionId: string;
  pid: number | null;
}

/** An admitted entry and its backend's key (null without `control`). Memory only. */
interface AdmittedEntry extends RegistryEntry {
  key: string | null;
}

/** A plugin backend, keyed by owner PID, port and token hash. Memory only. */
interface Backend {
  ownerPid: number;
  port: number;
  token: string;
  /** `sessionId` of one of its admitted entries (the request body's). */
  sessionId: string;
  /** The version its entry's `owner.argv1` path names (`answer_tool` pin); memory only. */
  pathVersion: string | null;
  status: "pending" | "ok" | "failed";
  /** The `capabilities` call in flight, or null. */
  check: Promise<void> | null;
  failedMono: number;
  actions: string[];
  version: string | null;
  checkedAt: number;
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

function backendKey(ownerPid: number, port: number, token: string): string {
  const hash = createHash("sha256").update(token).digest("hex").slice(0, 16);
  return `${ownerPid}:${port}:${hash}`;
}

export class SwttchRegistry {
  private readonly options: SwttchRegistryOptions;
  private readonly fs: RegistryFs;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private readonly membership: Membership;
  private readonly isAlive: (pid: number) => boolean;
  private readonly fetch: FetchFn;
  /** `start` ran (schedules scans). `rescan` also works before it (reconcile, story 1.7). */
  private started = false;
  /** `stop` ran: nothing is emitted, scheduled or called any more. */
  private stopped = false;
  private rescanTimer: unknown = null;
  private debounceTimer: unknown = null;
  /** The first file event since the last signal (freshness counts from it); null if none. */
  private fsEventAt: Stamp | null = null;
  private watcher: { close(): void } | null = null;
  private inFlight: Promise<RegistrySignal> | null = null;
  private queued: Promise<RegistrySignal> | null = null;
  /** Scan-level health (before backend failures): `absent`, `failing` or `ok`. */
  private base: Exclude<Swttch, "disabled"> = "absent";
  /** The `swttch` value of the last signal emitted. */
  private lastSwttch: Swttch = "absent";
  private lastEntries: AdmittedEntry[] = [];
  /** Consecutive bad reads per file name. */
  private readonly badReads = new Map<string, number>();
  private readonly backends = new Map<string, Backend>();
  private lastScanFailure: string | null = null;
  private lastPublished: string | null = null;
  /** The routes of the last signal emitted (JSON), to emit again when one changes. */
  private lastRoutes = "[]";
  /** The last pin observed (or persisted): the newest backend seen wins. */
  private pin: HolderPin | null;

  constructor(options: SwttchRegistryOptions) {
    this.options = options;
    this.fs = options.fs ?? nodeRegistryFs;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
    this.membership = options.membership ?? new Membership();
    this.isAlive = options.isAlive ?? processIsAlive;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.pin = options.initialPin ?? null;
  }

  /**
   * FB-7: whether session hosts may register as Swttch holders: the last observed Swttch
   * backend (a current one, else the persisted pin) is on the 0.39 series and lists every
   * pinned action. False when none was ever seen.
   */
  holderPinned(): boolean {
    const current = [...this.backends.values()].filter((backend) => backend.status === "ok");
    if (current.length > 0) {
      return current.some((backend) =>
        pinMatches({ version: backend.pathVersion, actions: backend.actions }),
      );
    }
    return this.pin !== null && pinMatches(this.pin);
  }
  /** Disabled: emits `disabled` once and never touches the dir. Else scans now and on schedule. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    if (!this.options.enabled) {
      this.emit();
      return;
    }
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.rescanTimer !== null) this.timers.clear(this.rescanTimer);
    if (this.debounceTimer !== null) this.timers.clear(this.debounceTimer);
    this.rescanTimer = null;
    this.debounceTimer = null;
    this.closeWatcher();
    this.backends.clear();
    this.lastEntries = [];
  }

  /**
   * Scans now (story 1.7's reconcile calls this) and resolves with the signal it emitted. A call
   * during a scan resolves with one more scan after it.
   */
  rescan(): Promise<RegistrySignal> {
    if (this.inFlight) {
      if (!this.queued) {
        this.queued = this.inFlight.then(
          () => this.afterQueued(),
          () => this.afterQueued(),
        );
      }
      return this.queued;
    }
    const run = this.scan().finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private afterQueued(): Promise<RegistrySignal> {
    this.queued = null;
    return this.rescan();
  }

  private async loop(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.rescan();
    } catch (error) {
      this.logScanFailure(errorCode(error));
    }
    if (this.stopped) return;
    this.rescanTimer = this.timers.set(() => {
      this.rescanTimer = null;
      void this.loop();
    }, this.options.rescanMs ?? REGISTRY_RESCAN_MS);
  }

  private async scan(): Promise<RegistrySignal> {
    if (!this.options.enabled) return this.emit();
    const roots = this.options.roots();
    if (roots.length === 0) {
      // Nothing could be admitted: the dir is not read and health stays as it is.
      this.lastEntries = [];
      this.backends.clear();
      this.publishCapabilities();
      return this.emit(this.lastSwttch);
    }
    const { dir } = this.options;
    let names: string[];
    try {
      names = await this.fs.readDir(dir);
    } catch (error) {
      const code = errorCode(error);
      this.closeWatcher();
      if (code === "ENOENT") this.lastScanFailure = null;
      else this.logScanFailure(code);
      return this.degrade(code === "ENOENT" ? "absent" : "failing");
    }
    this.lastScanFailure = null;
    this.ensureWatcher();
    const files = names.filter((name) => name.endsWith(".json")).sort();
    if (files.length === 0) return this.degrade("absent");

    const present = new Set(files);
    for (const name of [...this.badReads.keys()]) {
      if (!present.has(name)) this.badReads.delete(name);
    }
    let failing = false;
    let ownEntries = 0;
    let vanished = 0;
    const admitted: RegistryEntryFile[] = [];
    for (const name of files) {
      let entry: RegistryEntryFile | null = null;
      try {
        entry = parseEntry(await this.fs.readFile(join(dir, name)));
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          // Removed since the listing: not a bad read.
          this.badReads.delete(name);
          vanished += 1;
          continue;
        }
      }
      if (!entry) {
        const count = (this.badReads.get(name) ?? 0) + 1;
        this.badReads.set(name, count);
        if (count >= BAD_READS_TO_FAIL) failing = true;
        continue;
      }
      this.badReads.delete(name);
      // FB-7: a session host's own holder entry is not a Swttch backend: no signal, backend,
      // health or capabilities call (checked before the root rule, so it counts wherever it lies).
      if (entry.owner.argv1?.startsWith(SWTTCH_HOLDER_OWNER_PREFIX)) {
        ownEntries += 1;
        continue;
      }
      // AD-4: an entry outside every registered root leaves no trace.
      if (!this.membership.admit(entry.workingDir, roots)) continue;
      if (!this.isAlive(entry.pid) || !this.isAlive(entry.owner.pid)) continue;
      admitted.push(entry);
    }
    if (this.stopped) return this.signalOf(this.lastSwttch);
    // Only the hub's own hosts' entries: the same as an empty dir.
    if (ownEntries === files.length - vanished) return this.degrade("absent");

    const current = new Map<
      string,
      {
        ownerPid: number;
        port: number;
        token: string;
        sessionId: string;
        pathVersion: string | null;
      }
    >();
    for (const entry of admitted) {
      if (!entry.control) {
        failing = true;
        continue;
      }
      // AD-18: the key holds a hash prefix of the token, never the token.
      const key = backendKey(entry.owner.pid, entry.control.port, entry.control.token);
      if (!current.has(key)) {
        current.set(key, {
          ownerPid: entry.owner.pid,
          port: entry.control.port,
          token: entry.control.token,
          sessionId: entry.sessionId,
          pathVersion: backendVersionOf(entry.owner.argv1),
        });
      }
    }
    for (const key of [...this.backends.keys()]) {
      if (!current.has(key)) this.backends.delete(key);
    }
    const retryMs = this.options.retryMs ?? CAPABILITIES_RETRY_MS;
    for (const [key, target] of current) {
      let backend = this.backends.get(key);
      if (!backend) {
        backend = {
          ...target,
          status: "pending",
          check: null,
          failedMono: 0,
          actions: [],
          version: null,
          checkedAt: 0,
        };
        this.backends.set(key, backend);
        void this.callBackend(key, backend);
      } else {
        backend.sessionId = target.sessionId;
        backend.pathVersion = target.pathVersion;
        if (
          backend.status === "failed" &&
          backend.check === null &&
          this.clock.mono() - backend.failedMono >= retryMs
        ) {
          void this.callBackend(key, backend);
        }
      }
    }
    this.base = failing ? "failing" : "ok";
    this.lastEntries = admitted.map((entry) => ({
      pid: entry.pid,
      sessionId: entry.sessionId,
      ownerPid: entry.owner.pid,
      key: entry.control
        ? backendKey(entry.owner.pid, entry.control.port, entry.control.token)
        : null,
    }));
    this.publishCapabilities();
    return this.emit();
  }

  private observePin(backend: Backend): void {
    const next: HolderPin = { version: backend.pathVersion, actions: [...backend.actions] };
    if (this.pin && JSON.stringify(this.pin) === JSON.stringify(next)) return;
    this.pin = next;
    try {
      this.options.onPin?.(next);
    } catch (error) {
      this.options.log.error("swttch_pin_store_failed", {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** The dir is missing, empty or unreadable: no entries, no backends. */
  private degrade(base: "absent" | "failing"): RegistrySignal {
    this.base = base;
    this.badReads.clear();
    this.backends.clear();
    this.lastEntries = [];
    this.publishCapabilities();
    return this.emit();
  }

  /** Starts a `capabilities` call; resolves once its result is applied. Never rejects. */
  private callBackend(key: string, backend: Backend): Promise<void> {
    const target = { port: backend.port, token: backend.token, sessionId: backend.sessionId };
    const check = callCapabilities(
      this.fetch,
      target,
      this.options.timeoutMs ?? CAPABILITIES_TIMEOUT_MS,
    )
      .then((result) => {
        backend.check = null;
        if (this.stopped || this.backends.get(key) !== backend) return;
        if (result.ok) {
          backend.status = "ok";
          backend.actions = result.actions;
          backend.version = result.version;
          backend.checkedAt = this.clock.wall();
          this.observePin(backend);
        } else {
          backend.status = "failed";
          backend.failedMono = this.clock.mono();
          this.options.log.warn("swttch_capabilities_failed", {
            reason: result.reason,
            ...(result.status === undefined ? {} : { status: result.status }),
          });
        }
        this.publishCapabilities();
        if (
          this.health() !== this.lastSwttch ||
          JSON.stringify(this.routes()) !== this.lastRoutes
        ) {
          this.emit();
        }
      })
      .catch((error: unknown) => {
        backend.check = null;
        this.options.log.error("swttch_capabilities_apply_failed", {
          name: error instanceof Error ? error.name : "unknown",
        });
      });
    backend.check = check;
    return check;
  }

  /**
   * Sends `request` to the plugin route of the session's admitted entry (AD-40, C6): only
   * when its backend's last `capabilities` answered and listed the action; otherwise no call
   * is made. The body carries the entry's own `sessionId`. A refused or timed-out call re-runs
   * `capabilities` for that backend and waits for it before answering, so health and the
   * route state already show the failure. Logs `swttch_control` with the action, the outcome
   * and the HTTP status only: never the text or the token (AD-18).
   */
  async send(target: PluginSendTarget, request: ControlRequest): Promise<PluginSendResult> {
    const entry = this.stopped
      ? undefined
      : this.lastEntries.find((e) =>
          target.pid !== null ? e.pid === target.pid : e.sessionId === target.sessionId,
        );
    const backend = entry?.key ? this.backends.get(entry.key) : undefined;
    let result: PluginSendResult;
    if (!entry?.key || !backend) {
      result = { ok: false, kind: "missing" };
    } else if (backend.status === "failed") {
      result = { ok: false, kind: "failing" };
    } else if (
      backend.status !== "ok" ||
      !backend.actions.includes(request.action) ||
      // `answer_tool` is called only on the pinned Swttch series (OQ-E03-1).
      (request.action === "answer_tool" && !answerToolVersionOk(backend.pathVersion)) ||
      // `release` and `activity` (FB-7 part 2) need the full pin: 0.39.x and every pinned action.
      ((request.action === "release" || request.action === "activity") &&
        !pinMatches({ version: backend.pathVersion, actions: backend.actions }))
    ) {
      result = { ok: false, kind: "missing" };
    } else {
      result = await callControl(
        this.fetch,
        { port: backend.port, token: backend.token, sessionId: entry.sessionId },
        request,
        request.action === "release"
          ? (this.options.releaseTimeoutMs ?? RELEASE_TIMEOUT_MS)
          : (this.options.controlTimeoutMs ?? CONTROL_TIMEOUT_MS),
      );
      if (!result.ok && (result.kind === "refused" || result.kind === "timeout")) {
        await this.recheck(entry.key, backend);
      }
    }
    this.options.log.info("swttch_control", {
      action: request.action,
      outcome: result.ok ? "accepted" : result.kind,
      ...(!result.ok && "status" in result && result.status !== undefined
        ? { status: result.status }
        : {}),
    });
    return result;
  }

  /**
   * FB-7 part 2: the CLI PID of the last scan's admitted entry for `sessionId`, or null when
   * none is listed (the exit check of a take-over; memory only).
   */
  entryPid(sessionId: string): number | null {
    return this.lastEntries.find((e) => e.sessionId === sessionId)?.pid ?? null;
  }

  /** Re-runs `capabilities` for a backend now (or waits for the call in flight). */
  private recheck(key: string, backend: Backend): Promise<void> {
    if (this.stopped || this.backends.get(key) !== backend) return Promise.resolve();
    return backend.check ?? this.callBackend(key, backend);
  }

  /** The route state of every admitted entry (names only). */
  private routes(): RegistryRoute[] {
    return this.lastEntries.map((entry) => {
      const backend = entry.key ? this.backends.get(entry.key) : undefined;
      const state: RegistryRoute["state"] = !backend
        ? "missing"
        : backend.status === "ok"
          ? "ok"
          : backend.status === "failed"
            ? "failing"
            : "pending";
      return {
        pid: entry.pid,
        sessionId: entry.sessionId,
        state,
        actions: state === "ok" && backend ? [...backend.actions] : [],
        version: backend?.pathVersion ?? null,
        // Present only when true, so a route that is not pinned keeps its earlier shape.
        ...(state === "ok" &&
        backend &&
        pinMatches({ version: backend.pathVersion, actions: backend.actions })
          ? { pinned: true }
          : {}),
      };
    });
  }

  private health(): Swttch {
    if (!this.options.enabled) return "disabled";
    if (this.base !== "ok") return this.base;
    for (const backend of this.backends.values()) {
      if (backend.status === "failed") return "failing";
    }
    return "ok";
  }

  private signalOf(swttch: Swttch): RegistrySignal {
    const eventAt = this.fsEventAt;
    this.fsEventAt = null;
    return {
      kind: "registry",
      entries: this.lastEntries.map((entry) => ({
        pid: entry.pid,
        sessionId: entry.sessionId,
        ownerPid: entry.ownerPid,
      })),
      routes: this.routes(),
      swttch,
      at: stampOf(this.clock),
      ...(eventAt ? { eventAt } : {}),
    };
  }

  /** Builds the signal and hands it to `onSignal` (unless stopped). */
  private emit(swttch: Swttch = this.health()): RegistrySignal {
    const signal = this.signalOf(swttch);
    if (this.stopped) return signal;
    this.lastSwttch = swttch;
    this.lastRoutes = JSON.stringify(signal.routes ?? []);
    try {
      this.options.onSignal(signal);
    } catch (error) {
      this.options.log.error("swttch_apply_failed", {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
    return signal;
  }

  private publishCapabilities(): void {
    // `stop()` is final: a scan finishing during shutdown never touches the store.
    if (this.stopped) return;
    const backends: BackendCapabilities[] = [...this.backends.values()]
      .filter((backend) => backend.status === "ok")
      .sort((a, b) => a.ownerPid - b.ownerPid || a.port - b.port)
      .map((backend) => ({
        ownerPid: backend.ownerPid,
        actions: [...backend.actions],
        version: backend.version ?? backend.pathVersion,
        checkedAt: toTime(backend.checkedAt),
      }));
    const json = JSON.stringify(backends);
    if (json === this.lastPublished) return;
    this.lastPublished = json;
    try {
      this.options.onCapabilities?.(backends);
    } catch (error) {
      this.options.log.error("swttch_capabilities_store_failed", {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** Logs a scan failure once per distinct code (a failing dir is scanned every 3 s). */
  private logScanFailure(code: string): void {
    if (this.stopped || code === this.lastScanFailure) return;
    this.lastScanFailure = code;
    this.options.log.warn("swttch_scan_failed", { code });
  }

  private ensureWatcher(): void {
    if (this.watcher !== null || this.stopped) return;
    try {
      this.watcher = this.fs.watch(
        this.options.dir,
        () => this.onFsEvent(),
        () => this.closeWatcher(),
      );
    } catch {
      // The next scan tries again.
      this.watcher = null;
    }
  }

  private closeWatcher(): void {
    const watcher = this.watcher;
    this.watcher = null;
    try {
      watcher?.close();
    } catch {
      // Already closed.
    }
  }

  /** A file event: one scan ~100 ms later for all events meanwhile. */
  private onFsEvent(): void {
    if (this.stopped) return;
    if (this.fsEventAt === null) this.fsEventAt = stampOf(this.clock);
    if (this.debounceTimer !== null) return;
    this.debounceTimer = this.timers.set(() => {
      this.debounceTimer = null;
      void this.rescan().catch((error: unknown) => this.logScanFailure(errorCode(error)));
    }, this.options.debounceMs ?? REGISTRY_DEBOUNCE_MS);
  }
}
