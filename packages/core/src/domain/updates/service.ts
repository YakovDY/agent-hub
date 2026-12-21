/**
 * FB-64 D4: the hub's own update, core half. Pure logic over injected ports (clock, timers, the
 * fetch and unpack code, the launcher of the detached `update-run`, what the sessions hold), so
 * every transition is testable with fakes. The switch itself is done by a separate process, never
 * here: the core it replaces has to stop. State lives in `update.json` (shared with that process);
 * the offer and its plan text live in memory only.
 *
 * States: `off` (a checkout), `unknown` (no check yet), `checking`, `current`, `cannot_check`
 * (a failed check is never `current`), `downloading`, `ready`, `waiting` (something is held),
 * `installing`, `failed`, `rolled_back`.
 */
import {
  ErrorCodes,
  toTime,
  type UpdateOffer,
  type UpdateState,
  type UpdateStatus,
} from "@agent-hub/contract";
import {
  fileForPlatform,
  isNewerVersion,
  type ReleaseManifest,
} from "@agent-hub/platform/release-manifest";
import type { UpdateFile, UpdateResult, UpdateRun } from "@agent-hub/platform/update-file";
import type { Logger } from "../../log.ts";

/** A failed fetch, unpack or check: `code` is one of `network`, `not_found`, `signature`, `hash`, `space`, `unpack`, … */
export class UpdateFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`update failure: ${code}`);
    this.name = "UpdateFailure";
    this.code = code;
  }
}

/** The CLI half's download, check and unpack code (`packages/platform/src/update-fetch.ts`). */
export interface UpdateSourcePort {
  /** Reads `manifest.json` and `manifest.sig` from the source and opens them (signature first). Throws `UpdateFailure`. */
  fetchManifest(source: string): Promise<ReleaseManifest>;
  /** Downloads this platform's file, checks it and unpacks it into `versions/<version>`; a folder that is already valid is kept. Throws `UpdateFailure`. */
  fetchBundle(source: string, manifest: ReleaseManifest): Promise<void>;
}

export interface RunRequest {
  kind: "update" | "rollback";
  from: string;
  to: string;
  acceptSettings: boolean;
}

export interface UpdateDeps {
  /** The version this core runs. */
  version: string;
  /** False in a checkout: state `off`, nothing scheduled. */
  enabled: boolean;
  config: { auto: boolean; source: string };
  /** `<os>-<arch>` as Node names them. */
  platform: string;
  source: UpdateSourcePort;
  /** `update.json`: reads, and stores the time of a check that got an answer. */
  files: { read(): UpdateFile; setCheckedAt(iso: string): void };
  bundle: {
    /** The `settings` fingerprint of the running bundle; null when its `bundle.json` has none. */
    settings(): string | null;
    hasVersion(version: string): boolean;
  };
  /** The store's schema version now. */
  schema(): number;
  /** What the sessions hold now; `waiting` follows this. */
  held(): "approval" | "launch" | null;
  /** Starts the detached run; throws when it cannot. */
  startRun(request: RunRequest): void;
  runAlive(run: UpdateRun): boolean;
  /** The new version's `install --dry-run` text; null when it cannot be had. */
  settingsPlan(version: string): Promise<string | null>;
  publish(status: UpdateStatus): void;
  now(): number;
  random(): number;
  timers: {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
  log: Logger;
}

export type UpdateOutcome =
  | { ok: true; status: UpdateStatus }
  | { ok: false; httpStatus: number; code: string; message: string };

export const FIRST_CHECK_MIN_MS = 60_000;
export const FIRST_CHECK_MAX_MS = 600_000;
export const CHECK_EVERY_MS = 24 * 3_600_000;
/** A held moment may delay an install this long; then it is `ready` again. */
export const WAIT_MAX_MS = 15 * 60_000;
export const WAIT_POLL_MS = 5_000;
export const RUN_POLL_MS = 2_000;
/** A started run has this long to write its record before its absence means it left nothing. */
export const RUN_START_GRACE_MS = 60_000;
/** A run record older than this is dead whatever its pid says (a pid may be reused). */
export const RUN_STALE_MS = 30 * 60_000;
const RESTARTS_MAX = 2;

const BUSY: readonly UpdateState[] = ["checking", "downloading", "installing"];

export class UpdateService {
  private state: UpdateState;
  private offer: UpdateOffer | null = null;
  private reason: string | null = null;
  private failedVersion: string | null = null;
  private pending: RunRequest | null = null;
  private waitUntil = 0;
  private checking: Promise<UpdateStatus> | null = null;
  private checkTimer: unknown = null;
  private waitTimer: unknown = null;
  private runTimer: unknown = null;
  private installingSince = 0;
  private restarts = 0;
  private stopped = false;
  readonly enabled: boolean;
  private lastPublished = "";

  private readonly deps: UpdateDeps;

  constructor(deps: UpdateDeps) {
    this.deps = deps;
    this.enabled = deps.enabled;
    this.state = deps.enabled ? "unknown" : "off";
  }

  /** Reads the file once, picks up a run that was going on, and schedules the first check. */
  start(): void {
    if (!this.deps.enabled) return;
    this.installingSince = this.deps.now();
    const file = this.deps.files.read();
    if (file.run !== null) {
      this.installingSince = Date.parse(file.run.startedAt) || this.installingSince;
      this.followRun(file);
    } else if (
      file.last !== null &&
      file.last.result !== "ok" &&
      (file.checkedAt === null || file.last.at > file.checkedAt)
    ) {
      this.applyResult(file.last);
    }
    if (this.deps.config.auto) {
      const ms =
        FIRST_CHECK_MIN_MS + this.deps.random() * (FIRST_CHECK_MAX_MS - FIRST_CHECK_MIN_MS);
      this.scheduleCheck(Math.round(ms));
    }
    this.emit();
  }

  stop(): void {
    this.stopped = true;
    for (const handle of [this.checkTimer, this.waitTimer, this.runTimer]) {
      if (handle !== null) this.deps.timers.clear(handle);
    }
    this.checkTimer = this.waitTimer = this.runTimer = null;
  }

  status(): UpdateStatus {
    const file = this.deps.enabled ? this.deps.files.read() : null;
    return {
      state: this.state,
      version: this.deps.version,
      checkedAt: file?.checkedAt ?? null,
      offer: this.offer,
      reason: this.reason,
      failedVersion: this.failedVersion,
      previous: file === null ? null : this.previousOf(file),
    };
  }

  /** `updates.check` and the schedule: one check at a time; a request while one runs awaits it. */
  check(manual: boolean): Promise<UpdateStatus> {
    if (!this.deps.enabled || this.state === "installing" || this.state === "waiting") {
      return Promise.resolve(this.status());
    }
    this.checking ??= this.runCheck(manual).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  install(request: { version: string; acceptSettings?: boolean | undefined }): UpdateOutcome {
    const blocked = this.refuse();
    if (blocked) return blocked;
    if (
      (this.state !== "ready" && this.state !== "waiting") ||
      this.offer?.version !== request.version
    ) {
      return failure(409, ErrorCodes.updateChanged, "Another version is offered now.");
    }
    if (this.offer.settingsChanged && request.acceptSettings !== true) {
      return failure(
        409,
        ErrorCodes.updateSettingsConsent,
        "This version changes what the hub writes outside itself; confirm that first.",
      );
    }
    return this.begin({
      kind: "update",
      from: this.deps.version,
      to: request.version,
      acceptSettings: request.acceptSettings === true,
    });
  }

  rollback(request: { version: string; acceptDataLoss?: boolean | undefined }): UpdateOutcome {
    const blocked = this.refuse();
    if (blocked) return blocked;
    const previous = this.previousOf(this.deps.files.read());
    if (previous === null || previous.version !== request.version) {
      return failure(409, ErrorCodes.updateChanged, "The previous version is not that one.");
    }
    if (previous.losesData && request.acceptDataLoss !== true) {
      return failure(
        409,
        ErrorCodes.updateDataLoss,
        "Going back restores an older database; confirm that first.",
      );
    }
    return this.begin({
      kind: "rollback",
      from: this.deps.version,
      to: request.version,
      acceptSettings: false,
    });
  }

  private refuse(): UpdateOutcome | null {
    if (!this.deps.enabled) {
      return failure(422, ErrorCodes.unsupported, "This hub runs from a checkout.");
    }
    if (BUSY.includes(this.state)) {
      return failure(409, ErrorCodes.updateBusy, "An update step is going on.");
    }
    return null;
  }

  private begin(request: RunRequest): UpdateOutcome {
    const held = this.deps.held();
    if (held !== null) {
      this.pending = request;
      this.waitUntil = this.deps.now() + WAIT_MAX_MS;
      this.set("waiting", held);
      this.armWait();
      return { ok: true, status: this.status() };
    }
    return this.launch(request);
  }

  private launch(request: RunRequest): UpdateOutcome {
    this.pending = null;
    this.clearTimer("waitTimer");
    try {
      this.deps.startRun(request);
    } catch {
      this.deps.log.error("update_run_start_failed", { kind: request.kind });
      this.set("failed", "start");
      return failure(500, ErrorCodes.internal, "The update could not be started.");
    }
    this.installingSince = this.deps.now();
    this.restarts = 0;
    this.set("installing", null);
    this.armRunPoll();
    return { ok: true, status: this.status() };
  }

  private armWait(): void {
    this.clearTimer("waitTimer");
    this.waitTimer = this.deps.timers.set(() => this.waitTick(), WAIT_POLL_MS);
  }

  private waitTick(): void {
    this.waitTimer = null;
    if (this.stopped || this.pending === null) return;
    const held = this.deps.held();
    if (held === null) {
      this.launch(this.pending);
      return;
    }
    if (this.deps.now() >= this.waitUntil) {
      this.pending = null;
      this.deps.log.info("update_wait_expired", { reason: held });
      this.set(this.offer === null ? "unknown" : "ready", null);
      return;
    }
    if (this.reason !== held) this.set("waiting", held);
    this.armWait();
  }

  /** While a run is going on the file tells how it ends. */
  private armRunPoll(): void {
    this.clearTimer("runTimer");
    this.runTimer = this.deps.timers.set(() => this.runTick(), RUN_POLL_MS);
  }

  private runTick(): void {
    this.runTimer = null;
    if (this.stopped) return;
    this.followRun(this.deps.files.read());
  }

  private followRun(file: UpdateFile): void {
    const run = file.run;
    if (run === null) {
      const last = file.last;
      if (last !== null && Date.parse(last.at) >= this.installingSince - 1_000) {
        this.applyResult(last);
      } else if (this.state === "installing") {
        if (this.deps.now() - this.installingSince < RUN_START_GRACE_MS) {
          // The detached process has not written its record yet.
          this.armRunPoll();
        } else {
          // The run left no result: say nothing is known and let the next check decide.
          this.set("unknown", null);
        }
      }
      return;
    }
    const stale = this.deps.now() - (Date.parse(run.startedAt) || 0) > RUN_STALE_MS;
    if (!stale && this.deps.runAlive(run)) {
      this.set("installing", null);
      this.armRunPoll();
      return;
    }
    // Killed on the way: the run itself decides whether to go on or back.
    if (this.restarts >= RESTARTS_MAX) {
      this.deps.log.error("update_run_dead", { step: run.step });
      this.set("failed", "run");
      return;
    }
    this.restarts += 1;
    try {
      this.deps.startRun({
        kind: run.kind,
        from: run.from,
        to: run.to,
        acceptSettings: run.acceptSettings,
      });
    } catch {
      this.deps.log.error("update_run_start_failed", { kind: run.kind });
      this.set("failed", "start");
      return;
    }
    this.set("installing", null);
    this.armRunPoll();
  }

  private applyResult(last: UpdateResult): void {
    this.offer = null;
    if (last.result === "ok") {
      this.failedVersion = null;
      this.set("current", null);
    } else if (last.result === "rolled_back") {
      this.failedVersion = last.to;
      this.set("rolled_back", last.reason);
    } else {
      this.failedVersion = null;
      this.set("failed", last.reason);
    }
  }

  /** The version the last update was rolled back from; the automatic check does not offer it again. */
  private rolledBackVersion(): string | null {
    const last = this.deps.files.read().last;
    return last?.kind === "update" && last.result === "rolled_back" ? last.to : null;
  }

  private previousOf(file: UpdateFile): UpdateStatus["previous"] {
    const backup = file.backups[0];
    const last = file.last;
    const version =
      backup?.version ?? (last?.kind === "update" && last.result === "ok" ? last.from : null);
    if (
      version === null ||
      version === this.deps.version ||
      !this.deps.bundle.hasVersion(version)
    ) {
      return null;
    }
    return { version, losesData: backup !== undefined && backup.schema !== this.deps.schema() };
  }

  private scheduleCheck(ms: number): void {
    this.clearTimer("checkTimer");
    this.checkTimer = this.deps.timers.set(() => {
      this.checkTimer = null;
      if (this.stopped) return;
      void this.check(false)
        .catch(() => undefined)
        .finally(() => {
          if (!this.stopped && this.deps.config.auto) this.scheduleCheck(CHECK_EVERY_MS);
        });
    }, ms);
  }

  private async runCheck(manual: boolean): Promise<UpdateStatus> {
    const keep = { state: this.state, reason: this.reason };
    this.set("checking", null);
    let manifest: ReleaseManifest;
    try {
      manifest = await this.deps.source.fetchManifest(this.deps.config.source);
    } catch (error) {
      return this.cannotCheck(error);
    }
    try {
      this.deps.files.setCheckedAt(toTime(this.deps.now()));
    } catch {
      this.deps.log.warn("update_file_write_failed", {});
    }
    let newer: boolean;
    try {
      newer = isNewerVersion(manifest.version, this.deps.version);
    } catch {
      return this.cannotCheck(new UpdateFailure("manifest"));
    }
    const rolledBack = this.rolledBackVersion();
    if (!newer || (!manual && manifest.version === rolledBack)) {
      this.offer = null;
      // A rolled-back or failed result stays on show until the user leaves it behind.
      const stays = keep.state === "rolled_back" || keep.state === "failed";
      this.set(stays ? keep.state : "current", stays ? keep.reason : null);
      return this.status();
    }
    if (fileForPlatform(manifest, this.deps.platform) === null) {
      return this.cannotCheck(new UpdateFailure("platform"));
    }
    this.failedVersion = null;
    this.offer = {
      version: manifest.version,
      createdAt: manifest.createdAt as UpdateOffer["createdAt"],
      notes: manifest.notes ?? null,
      settingsChanged: false,
      settingsPlan: null,
    };
    this.set("downloading", null);
    try {
      await this.deps.source.fetchBundle(this.deps.config.source, manifest);
    } catch (error) {
      this.offer = null;
      return this.cannotCheck(error);
    }
    const own = this.deps.bundle.settings();
    const settingsChanged = own === null || own !== manifest.settings;
    const plan = settingsChanged
      ? await this.deps.settingsPlan(manifest.version).catch(() => null)
      : null;
    this.offer = { ...this.offer, settingsChanged, settingsPlan: plan };
    this.set("ready", null);
    return this.status();
  }

  private cannotCheck(error: unknown): UpdateStatus {
    const code = error instanceof UpdateFailure ? error.code : "network";
    this.offer = null;
    this.deps.log.warn("update_check_failed", { code });
    this.set("cannot_check", code);
    return this.status();
  }

  private clearTimer(name: "checkTimer" | "waitTimer" | "runTimer"): void {
    const handle = this[name];
    if (handle !== null) this.deps.timers.clear(handle);
    this[name] = null;
  }

  private set(state: UpdateState, reason: string | null): void {
    this.state = state;
    this.reason = reason;
    this.emit();
  }

  private emit(): void {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    this.deps.publish(status);
  }
}

function failure(httpStatus: number, code: string, message: string): UpdateOutcome {
  return { ok: false, httpStatus, code, message };
}
