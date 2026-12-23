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
 *
 * FB-108: with `updates.autoInstall` on, a `ready` version installs itself once `busy()` has had
 * nothing to say for `AUTO_QUIET_MS` (looked every `AUTO_LOOK_MS`). Never a version that changes
 * something outside the hub, one whose last run failed or was returned from (except FB-112,
 * `service_unavailable`, see `AUTO_RETRY_MS`), or a rollback.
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
import type {
  UpdateFile,
  UpdateReason,
  UpdateResult,
  UpdateRun,
} from "@agent-hub/platform/update-file";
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
  /** Finish the run that was killed; its own decision (forward or back) stands. Never a new run. */
  resume?: boolean;
}

/** The codes this service itself puts in `reason` (the platform lists the others). */
export const CORE_UPDATE_REASONS = ["network", "manifest", "platform", "start", "run"] as const;

export interface UpdateDeps {
  /** The version this core runs. */
  version: string;
  /** False in a checkout: state `off`, nothing scheduled. */
  enabled: boolean;
  config: { auto: boolean; source: string; autoInstall: boolean };
  /** `<os>-<arch>` as Node names them. */
  platform: string;
  source: UpdateSourcePort;
  /** `update.json`: reads, and stores the time of a check that got an answer. */
  files: { read(): UpdateFile; setCheckedAt(iso: string): void };
  bundle: {
    /** The fingerprint of what the install wrote (`install-manifest.json`); null when unknown. */
    installedSettings(): string | null;
    /** The `settings` fingerprint in `versions/<version>/bundle.json`; null when it has none. */
    settingsOf(version: string): string | null;
    hasVersion(version: string): boolean;
  };
  /** The store's schema version now. */
  schema(): number;
  /**
   * What the sessions hold now; `waiting` follows this. `automatic` (FB-108): only what is held
   * on this computer counts.
   */
  held(automatic?: boolean): "approval" | "launch" | null;
  /** FB-108: why the hub is in use now (`busy.ts`); null when nothing uses it. */
  busy(): string | null;
  /** FB-108: writes `updates.autoInstall` into `config.json`; throws when it cannot. */
  saveAutoInstall(value: boolean): void;
  /** Starts the detached run (or resumes the killed one); rejects when it cannot. */
  startRun(request: RunRequest): Promise<void>;
  /** The run's process is alive (pid and start time). */
  runAlive(run: UpdateRun): Promise<boolean>;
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
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

export const FIRST_CHECK_MIN_MS = 60_000;
export const FIRST_CHECK_MAX_MS = 600_000;
export const CHECK_EVERY_MS = 24 * 3_600_000;
/** A held moment may delay an install this long; then it is `ready` again. */
export const WAIT_MAX_MS = 15 * 60_000;
export const WAIT_POLL_MS = 5_000;
export const RUN_POLL_MS = 2_000;
/** A started run has this long to write its record before its absence means it left nothing. */
export const RUN_START_GRACE_MS = 60_000;
/** FB-108: how often a `ready` version looks whether the hub is free. */
export const AUTO_LOOK_MS = 60_000;
/** FB-108: how long the hub must be free without a break before it updates itself. */
export const AUTO_QUIET_MS = 10 * 60_000;
/** FB-108: a longer pause between two looks (the computer slept) starts the quiet time again. */
export const AUTO_GAP_MS = 3 * 60_000;
const RESTARTS_MAX = 2;
/**
 * FB-112: the run found that the hub could not be started again and stopped nothing. The cause is
 * the computer and not the version, so the version is not held against; to try again and again is
 * held back by this pause instead.
 */
export const AUTO_RETRY_MS = 6 * 3_600_000;
const NO_RESTART: UpdateReason = "service_unavailable";

const BUSY: readonly UpdateState[] = ["checking", "downloading", "installing"];
const NO_CHECK: readonly UpdateState[] = ["installing", "waiting", "downloading"];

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
  /** When a run was last started or resumed: it is not judged again before it has had its grace. */
  private runStartedAt = 0;
  private stopped = false;
  private autoInstall: boolean;
  private autoTimer: unknown = null;
  /** Since when every look found the hub free; null: the last one did not, or there was none. */
  private quietSince: number | null = null;
  private lookedAt = 0;
  /**
   * Versions this process already started by itself, and when: each gets one automatic try, and
   * another one after `AUTO_RETRY_MS` when the computer was the reason (FB-112).
   */
  private readonly autoTried = new Map<string, number>();
  readonly enabled: boolean;
  private lastPublished = "";

  private readonly deps: UpdateDeps;

  constructor(deps: UpdateDeps) {
    this.deps = deps;
    this.enabled = deps.enabled;
    this.state = deps.enabled ? "unknown" : "off";
    this.autoInstall = deps.config.autoInstall;
  }

  /** Reads the file once, picks up a run that was going on, and schedules the first check. */
  start(): void {
    if (!this.deps.enabled) return;
    this.installingSince = this.deps.now();
    const file = this.deps.files.read();
    if (file.run !== null) {
      this.installingSince = Date.parse(file.run.startedAt) || this.installingSince;
      void this.followRun(file);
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
    for (const handle of [this.checkTimer, this.waitTimer, this.runTimer, this.autoTimer]) {
      if (handle !== null) this.deps.timers.clear(handle);
    }
    this.checkTimer = this.waitTimer = this.runTimer = this.autoTimer = null;
  }

  /** FB-108: `updates.configure`; written to `config.json` first, then applied at once. */
  configure(autoInstall: boolean): UpdateOutcome {
    if (!this.deps.enabled) {
      return failure(422, ErrorCodes.unsupported, "This hub runs from a checkout.");
    }
    try {
      this.deps.saveAutoInstall(autoInstall);
    } catch {
      this.deps.log.error("update_config_write_failed", {});
      return failure(500, ErrorCodes.internal, "The setting could not be saved.");
    }
    this.autoInstall = autoInstall;
    this.emit();
    return { ok: true, status: this.status() };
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
      ...(file?.last?.devicesUnchecked === true ? { devicesUnchecked: true } : {}),
      ...(file === null ? {} : { autoInstall: this.autoInstall, ...this.installedOf(file) }),
      ...(this.autoBlocked() ? { autoBlocked: true } : {}),
    };
  }

  /** `updates.check` and the schedule: one check at a time; a request while one runs awaits it. */
  check(manual: boolean): Promise<UpdateStatus> {
    if (!this.deps.enabled || NO_CHECK.includes(this.state)) {
      return Promise.resolve(this.status());
    }
    this.checking ??= this.runCheck(manual).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  install(request: {
    version: string;
    acceptSettings?: boolean | undefined;
  }): Promise<UpdateOutcome> {
    const blocked = this.refuse();
    if (blocked) return Promise.resolve(blocked);
    const offer = this.offer;
    if (
      (this.state !== "ready" && this.state !== "waiting") ||
      offer?.version !== request.version
    ) {
      return Promise.resolve(
        failure(409, ErrorCodes.updateChanged, "Another version is offered now."),
      );
    }
    if (offer.settingsChanged && offer.settingsPlan === null) {
      // What would be written could not be listed, so there is nothing to agree to.
      return Promise.resolve(
        failure(
          409,
          ErrorCodes.updateSettingsConsent,
          "The list of settings changes could not be made; check again.",
          { reason: "no_plan" },
        ),
      );
    }
    if (offer.settingsChanged && request.acceptSettings !== true) {
      return Promise.resolve(
        failure(
          409,
          ErrorCodes.updateSettingsConsent,
          "This version changes what the hub writes outside itself; confirm that first.",
        ),
      );
    }
    return this.begin({
      kind: "update",
      from: this.deps.version,
      to: request.version,
      acceptSettings: request.acceptSettings === true,
    });
  }

  rollback(request: {
    version: string;
    acceptDataLoss?: boolean | undefined;
    acceptSettings?: boolean | undefined;
  }): Promise<UpdateOutcome> {
    const blocked = this.refuse();
    if (blocked) return Promise.resolve(blocked);
    const previous = this.previousOf(this.deps.files.read());
    if (previous === null || previous.version !== request.version) {
      return Promise.resolve(
        failure(409, ErrorCodes.updateChanged, "The previous version is not that one."),
      );
    }
    if (previous.settingsChanged === true && request.acceptSettings !== true) {
      return Promise.resolve(
        failure(
          409,
          ErrorCodes.updateSettingsConsent,
          "Going back changes what the hub writes outside itself; confirm that first.",
        ),
      );
    }
    if (previous.losesData && request.acceptDataLoss !== true) {
      return Promise.resolve(
        failure(
          409,
          ErrorCodes.updateDataLoss,
          "Going back restores an older database; confirm that first.",
        ),
      );
    }
    return this.begin({
      kind: "rollback",
      from: this.deps.version,
      to: request.version,
      acceptSettings: request.acceptSettings === true,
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

  private begin(request: RunRequest, automatic = false): Promise<UpdateOutcome> {
    const held = this.deps.held(automatic);
    if (held !== null && automatic) {
      // Never `waiting`: it would start later, maybe under the user's hands. Watch again.
      this.quietSince = null;
      return Promise.resolve({ ok: true, status: this.status() });
    }
    if (held !== null) {
      this.pending = request;
      this.waitUntil = this.deps.now() + WAIT_MAX_MS;
      this.set("waiting", held);
      this.armWait();
      return Promise.resolve({ ok: true, status: this.status() });
    }
    if (automatic) {
      this.autoTried.set(request.to, this.deps.now());
      this.deps.log.info("update_auto_install", { to: request.to });
    }
    return this.launch(request);
  }

  private async launch(request: RunRequest): Promise<UpdateOutcome> {
    this.pending = null;
    this.clearTimer("waitTimer");
    this.runStartedAt = this.deps.now();
    try {
      await this.deps.startRun(request);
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

  /** FB-108: the version that may install itself now; null: none, so nothing is watched. */
  private autoOffer(): UpdateOffer | null {
    const offer = this.offer;
    if (!this.autoInstall || this.state !== "ready" || offer === null) return null;
    if (offer.settingsChanged) return null;
    const { run, last } = this.deps.files.read();
    // A run left behind is finished or cleared by hand, never started over by itself.
    if (run !== null) return null;
    const lastTry = last?.kind === "update" && last.to === offer.version ? last : null;
    const computer = lastTry?.result === "failed" && lastTry.reason === NO_RESTART;
    const tried = this.autoTried.get(offer.version);
    if (tried !== undefined && !(computer && this.deps.now() - tried >= AUTO_RETRY_MS)) return null;
    if (lastTry !== null && lastTry.result !== "ok" && !computer) return null;
    if (last?.kind === "rollback" && last.result === "ok" && last.from === offer.version) {
      return null;
    }
    return offer;
  }

  /** The switch is on and the ready version waits for a click all the same. */
  private autoBlocked(): boolean {
    return (
      this.autoInstall &&
      this.state === "ready" &&
      this.offer?.settingsChanged === false &&
      this.autoOffer() === null
    );
  }

  /** Starts or ends the watch after any change. */
  private syncWatch(): void {
    if (this.stopped || this.autoOffer() === null) {
      this.clearTimer("autoTimer");
      this.quietSince = null;
    } else if (this.autoTimer === null) {
      this.quietSince = null;
      this.armAuto();
    }
  }

  private armAuto(): void {
    this.lookedAt = this.deps.now();
    this.autoTimer = this.deps.timers.set(() => this.autoTick(), AUTO_LOOK_MS);
  }

  private autoTick(): void {
    this.autoTimer = null;
    const offer = this.stopped ? null : this.autoOffer();
    if (offer === null) return;
    const now = this.deps.now();
    if (now - this.lookedAt > AUTO_GAP_MS) this.quietSince = null;
    if (this.deps.busy() !== null) this.quietSince = null;
    else this.quietSince ??= now;
    if (this.quietSince !== null && now - this.quietSince >= AUTO_QUIET_MS) {
      // The same path as the click.
      void this.begin(
        { kind: "update", from: this.deps.version, to: offer.version, acceptSettings: false },
        true,
      );
    }
    if (this.state === "ready" && this.autoOffer() !== null && this.autoTimer === null) {
      this.armAuto();
    }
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
      void this.launch(this.pending);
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
    void this.followRun(this.deps.files.read());
  }

  private async followRun(file: UpdateFile): Promise<void> {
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
    if (
      (await this.deps.runAlive(run)) ||
      this.deps.now() - this.runStartedAt < RUN_START_GRACE_MS
    ) {
      // Alive, or one was started a moment ago and has not written its own pid yet.
      this.set("installing", null);
      this.armRunPoll();
      return;
    }
    // FB-112: one resume in this process found that it may not stop the core: no further ones.
    if (run.blocked !== undefined && this.restarts > 0) {
      this.set("failed", NO_RESTART);
      return;
    }
    // Killed on the way: only resume it, its own decision (forward or back) stands.
    if (this.restarts >= RESTARTS_MAX) {
      this.deps.log.error("update_run_dead", { step: run.step });
      this.set("failed", "run");
      return;
    }
    this.restarts += 1;
    this.runStartedAt = this.deps.now();
    this.set("installing", null);
    try {
      await this.deps.startRun({
        kind: run.kind,
        from: run.from,
        to: run.to,
        acceptSettings: run.acceptSettings,
        resume: true,
      });
    } catch {
      this.deps.log.error("update_run_start_failed", { kind: run.kind });
      this.set("failed", "start");
      return;
    }
    this.armRunPoll();
  }

  private applyResult(last: UpdateResult): void {
    this.offer = null;
    if (last.result === "ok") {
      this.failedVersion = null;
      // A return asked for by the user says nothing about what is newest: look again.
      this.set(last.kind === "rollback" ? "unknown" : "current", null);
    } else if (last.result === "rolled_back") {
      this.failedVersion = last.to;
      this.set("rolled_back", last.reason);
    } else {
      this.failedVersion = null;
      this.set("failed", last.reason);
    }
  }

  /**
   * The version the automatic check does not offer again: the one an update was returned from
   * (by the run or by the user's rollback).
   */
  private rolledBackVersion(): string | null {
    const last = this.deps.files.read().last;
    if (last?.kind === "update" && last.result === "rolled_back") return last.to;
    if (last?.kind === "rollback" && last.result === "ok") return last.from;
    return null;
  }

  /** FB-108: the update that brought the running version, when the last run was one. */
  private installedOf(file: UpdateFile): Pick<UpdateStatus, "lastInstalled"> {
    const last = file.last;
    if (last?.kind !== "update" || last.result !== "ok" || last.to !== this.deps.version) return {};
    return {
      lastInstalled: { from: last.from, to: last.to, at: toTime(Date.parse(last.at)) },
    };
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
    const installed = this.deps.bundle.installedSettings();
    const own = this.deps.bundle.settingsOf(version);
    return {
      version,
      losesData: backup !== undefined && backup.schema !== this.deps.schema(),
      settingsChanged: installed === null || own === null || own !== installed,
    };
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
    // The check is answered now; the download goes on and its end arrives as an event.
    void this.download(manifest);
    return this.status();
  }

  private async download(manifest: ReleaseManifest): Promise<void> {
    const offer = this.offer;
    try {
      await this.deps.source.fetchBundle(this.deps.config.source, manifest);
    } catch (error) {
      this.cannotCheck(error);
      return;
    }
    if (this.stopped || offer === null) return;
    const installed = this.deps.bundle.installedSettings();
    const settingsChanged = installed === null || installed !== manifest.settings;
    const plan = settingsChanged
      ? await this.deps.settingsPlan(manifest.version).catch(() => null)
      : null;
    this.offer = { ...offer, settingsChanged, settingsPlan: plan };
    this.set("ready", null);
  }

  private cannotCheck(error: unknown): UpdateStatus {
    const code = error instanceof UpdateFailure ? error.code : "network";
    this.offer = null;
    this.deps.log.warn("update_check_failed", { code });
    this.set("cannot_check", code);
    return this.status();
  }

  private clearTimer(name: "checkTimer" | "waitTimer" | "runTimer" | "autoTimer"): void {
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
    this.syncWatch();
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    this.deps.publish(status);
  }
}

function failure(
  httpStatus: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): UpdateOutcome {
  return { ok: false, httpStatus, code, message, ...(details ? { details } : {}) };
}
