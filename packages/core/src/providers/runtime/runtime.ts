/**
 * The provider runtime (FB-49 P2; AD-99…AD-106). It carries every plugin's messages between the
 * core and the plugin over one envelope (`@agent-hub/contract/provider/v2`), on two transports:
 * `inline` for a first-party package (the core's own thread) and a `worker` thread for every
 * other plugin. A plugin that speaks the FB-15 v1 protocol runs through the v1 adapter and stays
 * watch-only. The built-in Claude is still wired by hand and is listed as a static entry.
 *
 * A plugin reports facts; the core stores and publishes them like any other session. A v2 worker
 * that crashes or hangs is restarted with a backoff and switched off after a crash loop; every
 * other failure switches a plugin off for good (one `provider_off` line). Logs carry the
 * provider id, op or event name, a code, a duration and a position only, never args, values,
 * data, marker names or option values (AD-105). Plugin stdout and stderr are discarded.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type {
  MachineLinkStatus,
  ProviderCapabilities,
  ProviderInfo,
  ProviderNotice,
  ProviderState,
  Session,
  TextCatalogue,
  UsageSnapshot,
} from "@agent-hub/contract";
import { ProviderReport } from "@agent-hub/contract/provider";
import {
  type EventData,
  EventMessage,
  type EventName,
  EventSchemas,
  HelloMessage,
  LOG_CODE,
  type Manifest,
  type NoteArgs,
  type NoteName,
  OP_TIMEOUT_MS,
  type OpArgs,
  type OpName,
  OpSchemas,
  type OpValue,
  PROVIDER_API,
  PROVIDER_V2_LIMITS,
  type ProjectInfo,
  ResultMessage,
  type StoredOwnSession,
  type ViaRoad,
} from "@agent-hub/contract/provider/v2";
import { z } from "zod";
import { defaultProviders } from "../../config-defaults.ts";
import type { ProviderBatchItem, ProviderUpsert, ProviderView } from "../../domain/roster.ts";
import type { LogFields, Logger } from "../../log.ts";
import { type CoreEnd, inlineChannel, type WorkerEnd, workerEnd } from "./channel.ts";
import { MarkerMatcher } from "./markers.ts";
import { mayBeUnprefixed, type ResolvedProvider, resolveProvider } from "./resolve.ts";
import { endedItemOf, memoryView, type SessionMemory, upsertItemOf } from "./session-memory.ts";
import { adaptV1Report, V1_CAPABILITIES } from "./v1-adapter.ts";

const V1Hello = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  name: z.string().min(1).max(64),
});
/** FB-94: how long a `resume` worker has to confirm its sessions at its first `reconcile`. */
const RESUME_BUDGET_MS = 5000;
const FLOOD_WINDOW_MS = 10_000;
const STOP_GRACE_MS = 1000;
const INLINE_STOP_GRACE_MS = 2000;
const STORAGE_FLUSH_MS = 25;
const DEFAULT_LAUNCH_TIMEOUT_MS = 20_000;
const DEFAULT_HOST_COMMAND_TIMEOUT_MS = 5000;
const NO_VALUE_OPS: ReadonlySet<string> = new Set([
  "prepare",
  "start",
  "stop",
  "session.stop",
  "attention.answer",
]);

/** FB-83: one instance of a plugin, added while the core runs (one machine, one instance). */
export interface ProviderInstance {
  specifier: string;
  /** The provider id the instance must say hello with. */
  instance: string;
  /** The user's name for it (`ProviderInfo.machine.label`). */
  label: string;
  /** `welcome.options`, in place of `providerOptions`; may hold a key, never logged. */
  options: Record<string, unknown>;
}

/** What an instance is called until its plugin says hello. */
const INSTANCE_NAME = "Agent Hub";

/** A plugin op that failed: the plugin's own code, or one of the runtime's. */
export class ProviderCallError extends Error {
  /** The plugin's result code, or `timeout`, `gone`, `invalid_result`, `too_large`, `unknown_provider`. */
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly retryable?: boolean;
  /** With `timeout` of a `LATE_OPS` op: the plugin's answer, should it still come. */
  late?: Promise<unknown>;
  constructor(
    code: string,
    message?: string,
    extra: { details?: Record<string, unknown>; retryable?: boolean } = {},
  ) {
    super(message ?? code);
    this.name = "ProviderCallError";
    this.code = code;
    this.details = extra.details;
    this.retryable = extra.retryable;
  }
}

/** A first-party plugin the core cannot run without failed to load or prepare (AD-102). */
export class RuntimeBootError extends Error {
  readonly kind: "lock_held" | "fatal";
  /** `prepare` failed with `bad_options`: whose setting and which one. */
  readonly badOptions: { provider: string; key: string } | null;
  constructor(kind: "lock_held" | "fatal", badOptions: RuntimeBootError["badOptions"] = null) {
    super(`provider boot: ${kind}`);
    this.name = "RuntimeBootError";
    this.kind = kind;
    this.badOptions = badOptions;
  }
}

/** The key `bad_options` names, as a config key path only (it is logged). */
function badOptionKey(error: unknown): string {
  const key = error instanceof ProviderCallError ? error.details?.key : undefined;
  return typeof key === "string" && /^[A-Za-z0-9_.-]{1,200}$|^\(root\)$/.test(key) ? key : "(root)";
}

/** The plugin's key-value storage (AD-105), `store/provider-state.ts` in the core. */
export interface ProviderStorage {
  load(provider: string): Map<string, { value: unknown; bytes: number }>;
  put(provider: string, key: string, valueJson: string, at: number): void;
  delete(provider: string, key: string): void;
}

export type SessionChange =
  | {
      provider: string;
      kind: "upsert";
      sessionId: string;
      data: ProviderUpsert;
      /**
       * The memory-only part of the same fact (steer, model, context…). The roster calls it
       * right after touching the session, so a change of it alone still yields an update.
       */
      apply?: () => void;
    }
  | {
      provider: string;
      kind: "ended";
      sessionId: string;
      /** Drops the session's memory inside the same change. */
      apply?: () => void;
      data: {
        state: "asleep" | "ended";
        endReason?: z.infer<(typeof EventSchemas)["session.ended"]>["endReason"];
      };
    }
  | {
      provider: string;
      /** P4b-1: several facts of one signal, applied as one transaction under one origin. */
      kind: "batch";
      origin: { source: string; at: number; settle: boolean; sampled?: false } | null;
      items: ProviderBatchItem[];
    };

export interface RuntimeOptions {
  /** `config.providers`, in order: absolute module paths or package names. */
  specifiers: readonly string[];
  /** `config.providerOptions`, passed to a plugin as given (`welcome.options`). */
  providerOptions: Readonly<Record<string, Record<string, unknown>>>;
  /** Specifiers that are not loaded but listed (tests; the shipped Claude is a real inline plugin since P4). */
  builtins?: Readonly<Record<string, ProviderInfo>>;
  /**
   * In-process services handed to a first-party inline module as the second argument of
   * `connect(channel, services)` (P4: the Claude package builds its parts from them). Keyed by
   * the package specifier; never given to a worker or to a plugin that is not first-party.
   */
  inlineServices?: (specifier: string) => unknown;
  log: Logger;
  coreVersion: string;
  /**
   * FB-94: the hub's home and upload store, for `welcome.dataDir` and `uploadsDir`; `dev` for
   * `welcome.dev`. Absent: `welcome` carries none of them.
   */
  dirs?: { home: string; uploads: string; uploadsTtlHours?: number; dev: boolean };
  /** FB-94: `health.changed` of a first-party plugin. */
  onHealth?: (provider: string, data: EventData<"health.changed">) => void;
  /** FB-94: `load.sample` of a first-party plugin. */
  onLoad?: (provider: string, data: EventData<"load.sample">) => void;
  /** `welcome.locale`; default `uk`. */
  locale?: string;
  /** The registered projects as a plugin sees them. */
  projects: () => readonly ProjectInfo[];
  storage?: ProviderStorage;
  /**
   * A session fact from a plugin, already prefixed; the core applies and publishes it. For a
   * `batch` it may return the core ids of the items it could not apply (P4b-3): the runtime asks
   * the plugin to send them again (`sessions.resend`).
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: a callback that returns nothing stays valid
  onSession: (change: SessionChange) => void | readonly string[];
  /** The plugin is off or restarting: its live sessions go asleep. */
  onOff: (provider: string) => void;
  /**
   * FB-94: a `resume` worker has started and answered (or missed) its first `reconcile`: the live
   * sessions it keeps that are not in `confirmed` (core ids) go asleep.
   */
  onResumed?: (provider: string, confirmed: ReadonlySet<string>) => void;
  /**
   * FB-94: ids only the package that declares one (or the unprefixed plugin) may take, also while
   * that package is not listed. Default: the ids of the default providers.
   */
  reservedIds?: readonly string[];
  onProviderUpdated?: (info: ProviderInfo) => void;
  onUsage?: (provider: string, usage: UsageSnapshot | null) => void;
  /** FB-83: `projects.report` of an `ownsProjects` package. */
  onProjects?: (provider: string, report: EventData<"projects.report">) => void;
  /** FB-116: `road.refused` of a machine. */
  onRoadRefused?: (provider: string, via: string[]) => void;
  /** Every event the runtime does not handle itself (turns, subagents, attention…). Absent: dropped. */
  onEvent?: (provider: string, ev: EventName, data: Record<string, unknown>) => void;
  /**
   * P4b-1: the provider's stored sessions for `sessions.seed`, own (unprefixed) ids. Absent:
   * an empty seed is sent.
   */
  seed?: (provider: string) => readonly StoredOwnSession[];
  /**
   * P4b-1: composes `model`, `effort` and `effortSource` of the wire from the plugin's reads
   * (model value, effort level); what it returns replaces the memory ones. Unused until Claude
   * moves onto the batch path.
   */
  settings?: (
    provider: string,
    coreSessionId: string,
    modelRead: string | null,
    effortRead: string | null,
  ) => Partial<Session> | undefined;
  /** FB-94: `session.upsert.applied`, by the core's session id. */
  onApplied?: (
    provider: string,
    coreSessionId: string,
    applied: NonNullable<EventData<"session.upsert">["applied"]> | null,
  ) => void;
  /** Hands a provider's `ProviderView` to the roster when its id is accepted. */
  registerView?: (provider: string, view: ProviderView) => void;
  /** Whether the roster holds the session (a rejected first upsert leaves no memory). */
  knowsSession?: (coreSessionId: string) => boolean;
  /** Longest time from creation to `start` done (v1: to `started`). Default 10 s. */
  startMs?: number;
  hubPackagesDir?: string;
  resolveModule?: (specifier: string) => string;
  /** Respawn delays after the 1st, 2nd, 3rd crash in the window. Default 1 s, 5 s, 30 s. */
  restartDelaysMs?: readonly number[];
  /** The crash-loop window. Default 10 min. */
  crashWindowMs?: number;
  /** Worker ping period and answer time. Default 30 s and 5 s. */
  pingMs?: number;
  pingAnswerMs?: number;
  /** Missed pings that count as a hang. Default 3. */
  pingMisses?: number;
  now?: () => number;
}

/** Extra time an inline `reconcile` op gets beyond the core's budget before it is cut. */
const RECONCILE_SLACK_MS = 1000;

/** FB-83 R5: the control ops that go on to another computer, and their limits there. */
export const MACHINE_COMMAND_OPS: ReadonlySet<OpName> = new Set([
  "session.message",
  "session.interrupt",
  "session.stop",
  "session.launch",
  "session.continue",
  "session.setModel",
  "session.setPermissionMode",
]);
/** FB-94: ops that hand the agent something: their answer still counts after the timeout. */
const LATE_OPS: ReadonlySet<string> = new Set<OpName>([
  "session.message",
  "session.launch",
  "session.continue",
]);
/** How long after its timeout such an answer is waited for. */
const LATE_ANSWER_MS = 5 * 60_000;
export const MACHINE_COMMAND_TIMEOUT_MS = 15_000;
export const MACHINE_LAUNCH_TIMEOUT_MS = 60_000;

type Transport = "builtin" | "inline" | "worker";

interface PendingOp {
  resolve: (value: unknown) => void;
  reject: (error: ProviderCallError) => void;
  timer: NodeJS.Timeout;
}

interface Entry {
  index: number;
  specifier: string;
  transport: Transport;
  resolved: ResolvedProvider | null;
  resolveFailed: boolean;
  builtin: ProviderInfo | null;
  /** First-party package with `required`: its failure stops the core (AD-102). */
  required: boolean;
  /** The one plugin allowed to keep unprefixed session ids (AD-104). */
  unprefixed: boolean;
  /** FB-94: the package says its sessions outlive the hub. */
  resume: boolean;
  /** FB-94: from its start until its first `reconcile` settled. */
  resuming: boolean;
  /** The accepted id, after a valid hello that no other plugin holds. */
  id: string | null;
  /** A valid hello whose id is not decided yet. */
  pendingId: string | null;
  /** FB-83: set for an instance (`addInstance`); its options and its name. */
  instance: ProviderInstance | null;
  /** First-party package with `machine`: it reports `link.changed`. */
  machine: boolean;
  /** FB-83: first-party package with `ownsProjects`: its sessions are another computer's. */
  ownsProjects: boolean;
  link: MachineLinkStatus | null;
  /** FB-83 R5: a machine's `texts.changed`, in place of its `hello` catalogue. */
  texts: TextCatalogue | null;
  /** Taken out by `removeInstance`: it only still answers its `stop`. */
  removed: boolean;
  protocol: 1 | 2 | null;
  name: string | null;
  manifest: Manifest | null;
  state: ProviderState;
  offReason: string | null;
  off: boolean;
  capabilities: ProviderCapabilities;
  notices: Map<string, ProviderNotice>;
  usage: UsageSnapshot | null;
  loadCpuMs: number;
  // connection
  end: CoreEnd | WorkerEnd | null;
  worker: Worker | null;
  /** Bumped on every respawn and crash: handlers of an older connection check it and stop. */
  gen: number;
  exited: Promise<void>;
  awaitingHello: boolean;
  nextOpId: number;
  pending: Map<number, PendingOp>;
  settledWaiters: Array<() => void>;
  /** Raw messages received while the id was pending. */
  held: unknown[];
  waitedFrom: number;
  createdAt: number;
  startedEarly: boolean;
  /** An `error` event arrived; the exit handler decides, after messages are drained. */
  errored: boolean;
  timer: NodeJS.Timeout | null;
  // limits
  eventLimit: number;
  windowStart: number;
  windowCount: number;
  invalidSeen: Set<string>;
  reportInvalidLogged: boolean;
  // restart and health
  crashes: number[];
  restartTimer: NodeJS.Timeout | null;
  pingTimer: NodeJS.Timeout | null;
  pongTimer: NodeJS.Timeout | null;
  misses: number;
  // memory
  sessions: Map<string, SessionMemory>;
  storageKeys: Map<string, number>;
  storageBytes: number;
  storageQueue: Map<string, string | null>;
  storageTimer: NodeJS.Timeout | null;
  /** FB-94: the port `prepare` answered with. */
  hookPort: number | null;
  /** FB-94: `log` lines of the current window (plugins that are not first-party). */
  logStart: number;
  logCount: number;
  /** Core ids of sessions a `sessions.resend` was sent for and no apply of them succeeded since. */
  resendAsked: Set<string>;
}

/** `{ provider, ... }` of one row of `GET /admin/v1/providers`. */
export interface AdminProviderRow {
  index: number;
  id: string | null;
  name: string | null;
  version: string | null;
  api: number | null;
  agent: string | null;
  state: ProviderState;
  offReason: string | null;
}

function negotiate(api: Manifest["api"]): number | null {
  const range = typeof api === "number" ? { min: api, max: api } : api;
  if (range.min > PROVIDER_API.max) return null;
  const version = Math.min(range.max, PROVIDER_API.max);
  return version >= range.min ? version : null;
}

function numberOption(options: Record<string, unknown> | undefined, key: string): number | null {
  const value = options?.[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export class ProviderRuntime {
  private readonly entries: Entry[] = [];
  private readonly options: RuntimeOptions;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly startMs: number;
  private readonly delays: readonly number[];
  private readonly crashWindowMs: number;
  private readonly pingMs: number;
  private readonly pingAnswerMs: number;
  private readonly pingMisses: number;
  private readonly matcher: MarkerMatcher;
  private stopping = false;
  private muted = false;
  private initialized = false;
  private workersStarted = false;
  private nextIndex = 0;
  /** Ids only the package that declares them (or the unprefixed plugin) may take. */
  private readonly reserved: ReadonlySet<string>;

  constructor(options: RuntimeOptions) {
    this.options = options;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.startMs = options.startMs ?? OP_TIMEOUT_MS.start;
    this.delays = options.restartDelaysMs ?? [1000, 5000, 30_000];
    this.crashWindowMs = options.crashWindowMs ?? 10 * 60_000;
    this.pingMs = options.pingMs ?? 30_000;
    this.pingAnswerMs = options.pingAnswerMs ?? 5000;
    this.pingMisses = options.pingMisses ?? 3;
    this.matcher = new MarkerMatcher({
      projects: () => options.projects(),
      markers: (provider) => this.find(provider)?.manifest?.projectMarkers,
      now: this.now,
    });
    this.reserved = new Set(
      options.reservedIds ?? defaultProviders().flatMap(({ id }) => (id === null ? [] : [id])),
    );
    let unprefixedGranted = false;
    options.specifiers.forEach((specifier, index) => {
      this.nextIndex = index + 1;
      const builtin = options.builtins?.[specifier] ?? null;
      const entry = this.newEntry(index, specifier, builtin ? "builtin" : "worker");
      if (builtin) {
        entry.builtin = builtin;
        entry.id = builtin.id;
        entry.protocol = 2;
        entry.name = builtin.name;
        entry.state = builtin.state;
        entry.capabilities = builtin.capabilities;
      } else {
        this.resolveEntry(entry);
        const resolved = entry.resolved;
        if (resolved?.firstParty && resolved.meta.transport !== "worker") {
          entry.transport = "inline";
          entry.required = resolved.meta.required === true;
          if (mayBeUnprefixed(resolved) && !unprefixedGranted) {
            unprefixedGranted = true;
            entry.unprefixed = true;
          }
        }
      }
      this.entries.push(entry);
    });
  }

  private resolveEntry(entry: Entry): void {
    try {
      entry.resolved = resolveProvider(entry.specifier, {
        hubPackagesDir: this.options.hubPackagesDir,
        resolveModule: this.options.resolveModule,
      });
      entry.machine = entry.resolved.meta.machine === true;
      entry.resume = entry.resolved.meta.resume === true && entry.instance === null;
      entry.ownsProjects = entry.resolved.firstParty && entry.resolved.meta.ownsProjects === true;
    } catch {
      entry.resolveFailed = true;
    }
  }

  // --- instances (FB-83) -----------------------------------------------------------------

  /** Adds one instance of a plugin, in a worker; false when its id is already in use. */
  addInstance(spec: ProviderInstance): boolean {
    const id = spec.instance;
    const taken =
      this.reserved.has(id) ||
      this.entries.some((other) => (other.instance?.instance ?? other.id) === id);
    if (taken) {
      this.log.warn("provider_instance_refused", { provider: id, reason: "id_taken" });
      return false;
    }
    const entry = this.newEntry(this.nextIndex, spec.specifier, "worker");
    this.nextIndex += 1;
    entry.instance = spec;
    this.resolveEntry(entry);
    this.entries.push(entry);
    if (entry.resolveFailed) {
      if (this.initialized) this.switchOff(entry, "resolve_failed");
    } else if (this.workersStarted && !this.stopping) {
      this.spawn(entry);
    }
    this.publish(entry);
    return true;
  }

  private findInstance(id: string): Entry | undefined {
    return this.entries.find((entry) => entry.instance?.instance === id);
  }

  /** Stops and forgets an instance: its sessions go asleep, its unwritten storage is dropped. */
  async removeInstance(id: string): Promise<boolean> {
    const entry = this.findInstance(id);
    if (!entry) return false;
    // Everything the core sees ends here, before the first await: the id is free at once.
    this.entries.splice(this.entries.indexOf(entry), 1);
    entry.removed = true;
    const wasOn = !entry.off && entry.id !== null;
    for (const timer of [entry.timer, entry.restartTimer, entry.storageTimer]) {
      if (timer) clearTimeout(timer);
    }
    entry.timer = entry.restartTimer = entry.storageTimer = null;
    entry.storageQueue = new Map();
    this.stopHealth(entry);
    this.failPending(entry, "gone");
    entry.sessions.clear();
    if (wasOn) this.options.onOff(id);
    if (wasOn && entry.worker) {
      await this.callEntry(entry, "stop", { graceMs: STOP_GRACE_MS }, STOP_GRACE_MS).catch(
        () => undefined,
      );
    }
    entry.off = true;
    entry.gen += 1;
    this.failPending(entry, "gone");
    await entry.worker?.terminate();
    return true;
  }

  /**
   * Try again now. A live instance gets `reconcile {wake}`; one that was switched off (a crash
   * loop, a bad hello) is started from new.
   */
  async reconnectInstance(id: string): Promise<boolean> {
    const entry = this.findInstance(id);
    if (!entry?.instance) return false;
    if (entry.off) {
      // Replaced in one step, so a removal meanwhile finds the new entry.
      const spec = entry.instance;
      const old = this.removeInstance(id);
      const added = this.addInstance(spec);
      await old;
      return added;
    }
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
      this.spawn(entry);
      return true;
    }
    if (entry.id !== null && !entry.awaitingHello) {
      await this.callEntry(entry, "reconcile", { trigger: "wake", budgetMs: 1000 }, 2000).catch(
        () => undefined,
      );
    }
    return true;
  }

  /**
   * FB-116: the roads of a machine. Kept in its options, so a restarted worker starts with them;
   * one that runs hears of them now.
   */
  setInstanceRoads(id: string, origin: string | null, roads: ViaRoad[]): void {
    const entry = this.findInstance(id);
    if (!entry?.instance || !entry.machine) return;
    const options = { ...(entry.instance.options as object), origin, roads };
    entry.instance = { ...entry.instance, options };
    if (entry.id !== null && !entry.awaitingHello && !entry.off) {
      this.sendNote(entry, "roads.set", { origin, roads });
    }
  }

  setInstanceLabel(id: string, label: string): void {
    const entry = this.findInstance(id);
    if (!entry?.instance) return;
    entry.instance = { ...entry.instance, label };
    this.publish(entry);
  }

  /** Every id a new instance must not take. */
  takenIds(): string[] {
    const ids = this.entries.flatMap((entry) => {
      const id = entry.instance?.instance ?? entry.id ?? entry.pendingId;
      return id === null ? [] : [id];
    });
    return [...this.reserved, ...ids];
  }

  /** The link of a machine instance as `ProviderInfo` shows it; null for anything else. */
  private machineOf(entry: Entry): ProviderInfo["machine"] | null {
    if (!entry.instance || !entry.machine) return null;
    const status: MachineLinkStatus = entry.link ?? {
      link: "connecting",
      since: new Date(entry.createdAt).toISOString(),
      lastSeenAt: null,
      version: null,
      os: null,
    };
    // A plugin that is not running cannot report: its link is what the runtime knows.
    const live = status.link === "online" || status.link === "connecting";
    const link =
      live && entry.state === "off"
        ? "offline"
        : live && entry.state === "restarting"
          ? "connecting"
          : status.link;
    return { ...status, link, label: entry.instance.label };
  }

  private newEntry(index: number, specifier: string, transport: Transport): Entry {
    return {
      index,
      specifier,
      transport,
      resolved: null,
      resolveFailed: false,
      builtin: null,
      required: false,
      unprefixed: false,
      resume: false,
      resuming: false,
      id: null,
      pendingId: null,
      instance: null,
      machine: false,
      ownsProjects: false,
      link: null,
      texts: null,
      removed: false,
      protocol: null,
      name: null,
      manifest: null,
      state: "starting",
      offReason: null,
      off: false,
      capabilities: V1_CAPABILITIES,
      notices: new Map(),
      usage: null,
      loadCpuMs: 0,
      end: null,
      worker: null,
      gen: 0,
      exited: Promise.resolve(),
      awaitingHello: false,
      nextOpId: 0,
      pending: new Map(),
      settledWaiters: [],
      held: [],
      waitedFrom: 0,
      createdAt: this.now(),
      startedEarly: false,
      errored: false,
      timer: null,
      eventLimit: PROVIDER_V2_LIMITS.eventsPer10s,
      windowStart: this.now(),
      windowCount: 0,
      invalidSeen: new Set(),
      reportInvalidLogged: false,
      crashes: [],
      restartTimer: null,
      pingTimer: null,
      pongTimer: null,
      misses: 0,
      sessions: new Map(),
      storageKeys: new Map(),
      storageBytes: 0,
      storageQueue: new Map(),
      storageTimer: null,
      hookPort: null,
      logStart: 0,
      logCount: 0,
      resendAsked: new Set(),
    };
  }

  // --- lifecycle -------------------------------------------------------------------------

  private init(): void {
    if (this.initialized) return;
    this.initialized = true;
    for (const entry of this.entries) {
      if (entry.resolveFailed) this.switchOff(entry, "resolve_failed");
    }
  }

  /**
   * AD-102 load + hello: imports every first-party plugin on the core's thread, connects the
   * inline channel and waits for its hello (id accepted, `welcome` sent). A `required` plugin
   * that fails stops the core.
   */
  async loadFirstParty(): Promise<void> {
    this.init();
    await Promise.all(
      this.entries
        .filter((entry) => entry.transport === "inline" && !entry.off)
        .map((entry) => this.loadInline(entry)),
    );
  }

  private async loadInline(entry: Entry): Promise<void> {
    const { resolved } = entry;
    if (!resolved) return;
    try {
      const module = (await import(pathToFileURL(resolved.modulePath).href)) as {
        default?: { api?: unknown; connect?: unknown };
      };
      const provider = module.default;
      if (provider?.api !== 2 || typeof provider.connect !== "function") {
        this.switchOff(entry, "bad_hello");
      } else {
        const channel = inlineChannel();
        entry.end = channel.core;
        entry.protocol = 2;
        entry.awaitingHello = true;
        this.wire(entry);
        (provider as { connect: (end: unknown, services?: unknown) => void }).connect(
          channel.plugin,
          this.options.inlineServices?.(entry.specifier),
        );
        await this.settledOrOff(entry, this.startMs);
        if (!entry.off && entry.id === null) this.switchOff(entry, "start_timeout");
      }
    } catch {
      this.switchOff(entry, "error");
    }
    if (entry.off && entry.required) throw new RuntimeBootError("fatal");
  }

  /** AD-102 prepare: a first-party plugin takes its exclusive resources. */
  async prepare(): Promise<void> {
    for (const entry of this.entries) {
      if (entry.transport !== "inline" || entry.off || entry.id === null) continue;
      try {
        const value = await this.callEntry(entry, "prepare", {}, OP_TIMEOUT_MS.prepare);
        const parsed = OpSchemas.prepare.value.safeParse(value ?? {});
        entry.hookPort = parsed.success ? (parsed.data.hookPort ?? null) : null;
      } catch (error) {
        const code = error instanceof ProviderCallError ? error.code : "internal";
        this.log.warn("provider_prepare_failed", {
          index: entry.index,
          provider: entry.id,
          code,
        });
        if (entry.required)
          throw new RuntimeBootError(
            code === "lock_held" ? "lock_held" : "fatal",
            code === "bad_options" ? { provider: entry.id, key: badOptionKey(error) } : null,
          );
        this.switchOff(entry, "prepare_failed");
      }
    }
  }

  /** FB-94: the port the hooks arrive on, as the plugin that bound it answered `prepare`; 0: none. */
  hookPort(): number {
    return this.entries.find((entry) => entry.hookPort !== null && !entry.off)?.hookPort ?? 0;
  }

  /**
   * The inline plugins' share of the core's reconcile (AD-17): one `reconcile` op each, in
   * parallel. The folded poll is `failed` when any plugin's failed, else `ok` when any succeeded,
   * else `skipped` (attention settles from it). An op that fails or runs past the budget (plus a
   * second of slack, so a plugin that respects the budget is never cut) counts as `skipped`.
   */
  async reconcile(
    trigger: "start" | "wake",
    budgetMs: number,
  ): Promise<"ok" | "failed" | "skipped"> {
    if (trigger === "wake") this.reconcileWorkers(budgetMs);
    const polls = await Promise.all(
      this.entries
        .filter((entry) => entry.transport === "inline" && !entry.off && entry.id !== null)
        .map(async (entry): Promise<"ok" | "failed" | "skipped"> => {
          try {
            const value = (await this.callEntry(
              entry,
              "reconcile",
              { trigger, budgetMs },
              budgetMs + RECONCILE_SLACK_MS,
            )) as { poll?: "ok" | "failed" | "skipped" } | undefined;
            return value?.poll ?? "skipped";
          } catch (error) {
            this.log.warn("provider_reconcile_failed", {
              provider: entry.id,
              code: error instanceof ProviderCallError ? error.code : "internal",
            });
            return "skipped";
          }
        }),
    );
    if (polls.includes("failed")) return "failed";
    return polls.includes("ok") ? "ok" : "skipped";
  }

  /**
   * FB-49 P13: after the Mac wakes, every worker that is welcomed and not off gets the same
   * `reconcile` op so it re-reads its own sources. Fire and forget: the core's reconcile never
   * waits for a worker and never folds its answer (Claude's attention settles from the inline
   * poll). A worker that lacks the op, fails or runs past the budget is logged by code and
   * nothing else: no restart, no crash count (an op timeout is not a missed ping). Not sent on
   * `start`: a worker sends its picture after `welcome`. A v1 plugin has no ops.
   */
  private reconcileWorkers(budgetMs: number): void {
    for (const entry of this.entries) {
      if (
        entry.transport !== "worker" ||
        entry.protocol !== 2 ||
        entry.off ||
        entry.id === null ||
        entry.awaitingHello ||
        (entry.state !== "on" && entry.state !== "starting")
      ) {
        continue;
      }
      const provider = entry.id;
      void this.callEntry(
        entry,
        "reconcile",
        { trigger: "wake", budgetMs },
        budgetMs + RECONCILE_SLACK_MS,
      ).catch((error: unknown) => {
        this.log.info("provider_worker_reconcile_failed", {
          provider,
          code: error instanceof ProviderCallError ? error.code : "internal",
        });
      });
    }
  }

  /** After the API binds: `start` for every first-party plugin. */
  async startInline(): Promise<void> {
    await Promise.all(
      this.entries
        .filter((entry) => entry.transport === "inline" && !entry.off && entry.id !== null)
        .map((entry) => this.runStart(entry, entry.gen)),
    );
  }

  /** Starts every worker and returns at once (a plugin never delays the core). */
  startWorkers(): void {
    this.init();
    this.workersStarted = true;
    for (const entry of this.entries) {
      if (entry.transport === "worker" && !entry.off) this.spawn(entry);
    }
  }

  /**
   * Stops applying events (shutdown has begun); `stop()` still ends the plugins. An inline
   * plugin's `session.batch` applies until then (its hook listener is still closing), and so do
   * its storage writes (`stop()` flushes them).
   */
  mute(): void {
    this.muted = true;
  }

  /** `stop` op for v2 plugins, `stop` message for v1, then terminates what is left after 1 s. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.muted = true;
    for (const entry of this.entries) {
      for (const timer of [entry.timer, entry.restartTimer, entry.pingTimer, entry.pongTimer]) {
        if (timer) clearTimeout(timer);
      }
      entry.timer = entry.restartTimer = entry.pingTimer = entry.pongTimer = null;
    }
    const live = this.entries.filter(
      (entry) => !entry.off && entry.end !== null && entry.id !== null,
    );
    const inlineStops = live
      .filter((entry) => entry.transport === "inline" && entry.protocol === 2)
      .map((entry) =>
        this.callEntry(
          entry,
          "stop",
          { graceMs: INLINE_STOP_GRACE_MS },
          INLINE_STOP_GRACE_MS,
        ).catch(() => undefined),
      );
    const workers = live.filter((entry) => entry.transport === "worker");
    const workerStops = workers
      .filter((entry) => entry.protocol === 2)
      .map((entry) =>
        this.callEntry(entry, "stop", { graceMs: STOP_GRACE_MS }, STOP_GRACE_MS).catch(
          () => undefined,
        ),
      );
    for (const entry of workers.filter((candidate) => candidate.protocol === 1)) {
      (entry.end as WorkerEnd).sendStop();
    }
    await Promise.all(inlineStops);
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      // A v2 worker cannot end its own thread: its `stop` result is the signal, then it is terminated.
      Promise.all([
        ...workerStops,
        ...workers.filter((entry) => entry.protocol === 1).map((entry) => entry.exited),
      ]),
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, STOP_GRACE_MS);
      }),
    ]);
    clearTimeout(grace);
    for (const entry of this.entries) this.flushStorage(entry);
    await Promise.all(
      this.entries.map((entry) => (entry.worker ? entry.worker.terminate() : undefined)),
    );
  }

  // --- workers ---------------------------------------------------------------------------

  private spawn(entry: Entry): void {
    const { resolved } = entry;
    if (!resolved) return;
    entry.gen += 1;
    const gen = entry.gen;
    const url = new URL(
      import.meta.url.endsWith(".ts") ? "../plugin-worker.ts" : "../plugin-worker.js",
      import.meta.url,
    );
    const worker = new Worker(url, {
      workerData: {
        path: resolved.modulePath,
        ...(entry.instance ? { instance: entry.instance.instance } : {}),
      },
      stdout: true,
      stderr: true,
    });
    // Plugin output never reaches the core's logs.
    worker.stdout.resume();
    worker.stderr.resume();
    entry.worker = worker;
    entry.end = workerEnd(worker);
    entry.errored = false;
    entry.awaitingHello = true;
    entry.resuming = entry.resume;
    entry.startedEarly = false;
    entry.createdAt = this.now();
    entry.exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
    entry.timer = setTimeout(() => this.switchOff(entry, "start_timeout"), this.startMs);
    entry.timer.unref();
    // Node delivers the uncaught-error notice on the worker's internal port, apart from
    // `parentPort` messages, so under load `error` can arrive before `hello`. Only mark it here;
    // Node drains both ports before `exit`, so the id is known when the decision is made.
    worker.on("error", () => {
      if (entry.gen !== gen) return;
      entry.errored = true;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    });
    worker.on("exit", () => this.onExit(entry, gen));
    this.wire(entry);
    (entry.end as WorkerEnd).onPong(() => {
      if (entry.gen !== gen) return;
      if (entry.pongTimer) clearTimeout(entry.pongTimer);
      entry.pongTimer = null;
      entry.misses = 0;
    });
  }

  private onExit(entry: Entry, gen: number): void {
    if (entry.gen !== gen || this.stopping || entry.off) return;
    if (entry.removed) {
      this.failPending(entry, "gone");
      return;
    }
    if (entry.protocol === 2 && entry.id !== null) {
      this.crash(entry, entry.errored ? "error" : "exit");
    } else {
      this.switchOff(entry, entry.errored ? "error" : "exit");
    }
  }

  /**
   * A v2 worker died or hung: its sessions go asleep, it is respawned after 1 s, 5 s, 30 s, and
   * switched off for good when a fourth crash falls inside the window.
   */
  private crash(entry: Entry, why: string): void {
    if (this.stopping || entry.off) return;
    entry.gen += 1;
    this.stopHealth(entry);
    const worker = entry.worker;
    entry.worker = null;
    entry.end = null;
    if (worker) void worker.terminate();
    this.failPending(entry, "gone");
    entry.held = [];
    entry.sessions.clear();
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    const at = this.now();
    entry.crashes = entry.crashes.filter((time) => at - time < this.crashWindowMs);
    entry.crashes.push(at);
    if (entry.id !== null) this.options.onOff(entry.id);
    if (entry.crashes.length > this.delays.length) {
      this.switchOff(entry, "crash_loop");
      return;
    }
    entry.state = "restarting";
    this.publish(entry);
    const delayMs = this.delays[entry.crashes.length - 1] ?? 30_000;
    this.log.warn("provider_restarting", {
      index: entry.index,
      provider: entry.id,
      reason: why,
      delayMs,
    });
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null;
      if (!this.stopping && !entry.off) this.spawn(entry);
    }, delayMs);
    entry.restartTimer.unref();
  }

  private startPing(entry: Entry): void {
    const end = entry.end as WorkerEnd | null;
    if (!end || entry.transport !== "worker" || entry.protocol !== 2) return;
    this.stopHealth(entry);
    const gen = entry.gen;
    entry.misses = 0;
    entry.pingTimer = setInterval(() => {
      if (entry.gen !== gen || this.stopping || entry.off) return;
      if (entry.pongTimer) clearTimeout(entry.pongTimer);
      end.ping();
      entry.pongTimer = setTimeout(() => {
        entry.pongTimer = null;
        if (entry.gen !== gen) return;
        entry.misses += 1;
        if (entry.misses >= this.pingMisses) this.crash(entry, "hung");
      }, this.pingAnswerMs);
      entry.pongTimer.unref();
    }, this.pingMs);
    entry.pingTimer.unref();
  }

  private stopHealth(entry: Entry): void {
    if (entry.pingTimer) clearInterval(entry.pingTimer);
    if (entry.pongTimer) clearTimeout(entry.pongTimer);
    entry.pingTimer = null;
    entry.pongTimer = null;
  }

  // --- messages --------------------------------------------------------------------------

  private wire(entry: Entry): void {
    const gen = entry.gen;
    entry.end?.onMessage((message) => {
      if (entry.gen === gen) this.onMessage(entry, message);
    });
  }

  private onMessage(entry: Entry, message: unknown): void {
    if (entry.off) return;
    if (typeof message !== "object" || message === null) return;
    const { t } = message as { t?: unknown };
    if (t === "result") {
      this.onResult(entry, message);
      return;
    }
    if (entry.removed) return;
    // A hook admitted before the ingress closed still stores its session's last state, and a
    // host that ends while the core shuts down still deletes its record (an inline plugin's
    // `storage.put`/`storage.delete` apply until `stop()` flushes them).
    const ev = (message as { ev?: unknown }).ev;
    const lastBatch = !this.stopping && entry.transport === "inline" && ev === "session.batch";
    const lastStorage =
      entry.transport === "inline" && (ev === "storage.put" || ev === "storage.delete");
    // FB-94: what a plugin logs while it stops (held hooks released, links closed) is written.
    const lastLog = entry.transport === "inline" && ev === "log";
    if (this.muted && !lastBatch && !lastStorage && !lastLog) return;
    if (t === "hello") {
      this.onHello(entry, message);
    } else if (t === "event" || t === "report") {
      if (!this.countEvent(entry)) return;
      if (entry.id === null) {
        if (entry.pendingId !== null) entry.held.push(message);
        return;
      }
      this.dispatch(entry, message);
    } else if (t === "started" && entry.protocol === 1) {
      if (entry.pendingId === null && entry.id === null) return;
      if (entry.id === null) {
        entry.startedEarly = true;
        return;
      }
      this.markStarted(entry);
    }
  }

  private dispatch(entry: Entry, message: unknown): void {
    const { t } = message as { t?: unknown };
    if (t === "event" && entry.protocol === 2) this.onEvent(entry, message);
    else if (t === "report" && entry.protocol === 1) {
      this.onV1Report(entry, (message as { report?: unknown }).report);
    }
  }

  /**
   * At most `eventLimit` messages per 10 s from a worker; false after it was cut off. Inline
   * plugins are exempt (they share the core's thread and are first-party), but counted. A
   * `resume` worker may send its picture twice at its start: by itself after `welcome` and for the
   * core's `reconcile`.
   */
  private countEvent(entry: Entry): boolean {
    const at = this.now();
    if (at - entry.windowStart > FLOOD_WINDOW_MS) {
      entry.windowStart = at;
      entry.windowCount = 0;
    }
    entry.windowCount += 1;
    const limit = entry.eventLimit * (entry.resuming ? 2 : 1);
    if (entry.transport === "worker" && entry.windowCount > limit) {
      this.switchOff(entry, "flood");
      return false;
    }
    return true;
  }

  private onHello(entry: Entry, message: object): void {
    if (!entry.awaitingHello) return;
    entry.awaitingHello = false;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    let id: string;
    if ("manifest" in message) {
      const hello = HelloMessage.safeParse(message);
      if (!hello.success) {
        this.switchOff(entry, "bad_hello");
        return;
      }
      const { manifest } = hello.data;
      entry.manifest = manifest;
      entry.texts = null;
      entry.name = manifest.name;
      if (negotiate(manifest.api) !== 2) {
        this.switchOff(entry, "api_unsupported", manifest.id);
        return;
      }
      id = manifest.id;
      entry.protocol = 2;
      entry.manifest = manifest;
      entry.name = manifest.name;
      entry.capabilities = manifest.capabilities;
      entry.eventLimit = Math.min(
        PROVIDER_V2_LIMITS.eventsPer10s,
        manifest.limits?.eventsPer10s ?? PROVIDER_V2_LIMITS.eventsPer10s,
      );
    } else {
      const hello = V1Hello.safeParse(message);
      if (!hello.success || entry.transport === "inline") {
        this.switchOff(entry, "bad_hello");
        return;
      }
      id = hello.data.id;
      entry.protocol = 1;
      entry.name = hello.data.name;
    }
    // FB-94: the id the core already relied on (kept sessions, reserved ids) must be the one.
    const declared = entry.resolved?.meta.id;
    if (!entry.instance && declared !== undefined && id !== declared) {
      this.switchOff(entry, "bad_hello");
      return;
    }
    if (entry.instance && id !== entry.instance.instance) {
      this.switchOff(entry, "bad_hello");
      return;
    }
    if (entry.id !== null) {
      // A restarted worker says hello again: it must be the same plugin.
      if (id !== entry.id || entry.protocol !== 2) {
        this.switchOff(entry, "bad_hello");
        return;
      }
      this.publish(entry);
      this.afterAccepted(entry);
      return;
    }
    // An instance's id was fixed when it was added: it waits for nobody and nobody waits for it.
    if (entry.instance) {
      if (this.entries.some((other) => other !== entry && !other.off && other.id === id)) {
        this.switchOff(entry, "id_taken", id);
      } else {
        this.accept(entry, id);
      }
      return;
    }
    // The id is decided in the order of `providers`, so a duplicate is won by the earlier entry
    // on every boot. The wait does not count against this plugin's start time.
    entry.pendingId = id;
    entry.waitedFrom = this.now();
    this.settle();
  }

  /**
   * Decides pending ids in config order: a plugin waits until every earlier entry has said hello
   * (accepted or off) or is off, then takes its id or is switched off as `id_taken`. First-party
   * (inline) entries settle among themselves first, so a worker that is not up yet never holds
   * them back.
   */
  private settle(): void {
    this.settlePass((entry) => entry.transport === "inline");
    this.settlePass(() => true);
  }

  private settlePass(considered: (entry: Entry) => boolean): void {
    for (const entry of this.entries) {
      if (!considered(entry) || entry.instance || entry.off || entry.id !== null) continue;
      const id = entry.pendingId;
      if (id === null) return; // no hello yet: every later entry waits for it
      const taken =
        (this.reserved.has(id) && !entry.unprefixed && this.declaredId(entry) !== id) ||
        this.entries.some(
          (other) => other !== entry && !other.off && (other.instance?.instance ?? other.id) === id,
        );
      if (taken) {
        this.switchOff(entry, "id_taken", id);
        continue;
      }
      this.accept(entry, id);
      if (this.stopping) return;
    }
  }

  /** The id a first-party package declares for itself; null otherwise. */
  private declaredId(entry: Entry): string | null {
    return entry.resolved?.firstParty ? (entry.resolved.meta.id ?? null) : null;
  }

  private accept(entry: Entry, id: string): void {
    entry.id = id;
    entry.pendingId = null;
    for (const waiter of entry.settledWaiters.splice(0)) waiter();
    this.options.registerView?.(id, this.viewOf(entry));
    this.publish(entry);
    const held = entry.held;
    entry.held = [];
    this.afterAccepted(entry);
    for (const raw of held) {
      if (entry.off || this.stopping) return;
      this.dispatch(entry, raw);
    }
    if (entry.protocol === 1) {
      if (entry.startedEarly) {
        this.markStarted(entry);
      } else {
        // The rest of the start budget, counted from the hello.
        const left = Math.max(1, this.startMs - (entry.waitedFrom - entry.createdAt));
        entry.timer = setTimeout(() => this.switchOff(entry, "start_timeout"), left);
        entry.timer.unref();
      }
    }
  }

  /** v2: `welcome`, then a worker's `start`; an inline plugin starts after the API binds. */
  private afterAccepted(entry: Entry): void {
    if (entry.protocol !== 2 || entry.id === null || !entry.end) return;
    this.flushStorage(entry);
    const stored = this.options.storage?.load(entry.id) ?? new Map();
    entry.storageKeys = new Map();
    entry.storageBytes = 0;
    const storage: Record<string, unknown> = {};
    for (const [key, { value, bytes }] of stored) {
      storage[key] = value;
      entry.storageKeys.set(key, bytes);
      entry.storageBytes += bytes;
    }
    this.sendNote(entry, "welcome", {
      api: 2,
      coreVersion: this.options.coreVersion,
      locale: this.options.locale ?? "uk",
      projects: this.projectsFor(entry),
      options: entry.instance?.options ?? this.options.providerOptions[entry.id] ?? {},
      storage,
      ...this.dirsFor(entry),
    });
    this.sendSeed(entry);
    if (entry.transport === "worker") void this.runStart(entry, entry.gen);
  }

  /**
   * FB-94: `dataDir`, `uploadsDir` and `dev` of `welcome`. The private folder is made here; a
   * first-party package may keep the hub's home instead. An instance (another computer) gets
   * no folder.
   */
  private dirsFor(entry: Entry): { dataDir?: string; uploadsDir?: string; dev?: boolean } {
    const dirs = this.options.dirs;
    if (!dirs || entry.id === null || entry.instance !== null) return {};
    const rest = {
      uploadsDir: dirs.uploads,
      dev: dirs.dev,
      ...(dirs.uploadsTtlHours === undefined ? {} : { uploadsTtlHours: dirs.uploadsTtlHours }),
    };
    if (this.isFirstParty(entry) && entry.resolved?.meta.dataDir === "home") {
      return { dataDir: dirs.home, ...rest };
    }
    const dataDir = join(dirs.home, "plugins", entry.id);
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      this.log.warn("provider_data_dir_failed", {
        provider: entry.id,
        code: String((error as NodeJS.ErrnoException).code ?? "unknown"),
      });
      return rest;
    }
    return { dataDir, ...rest };
  }

  /** A machine never hears of this computer's projects; its own are its business (R3). */
  private projectsFor(entry: Entry): ProjectInfo[] {
    return entry.machine ? [] : this.options.projects().map((project) => ({ ...project }));
  }

  /** P4b-1: the plugin's own stored sessions in chunks of at most `batchItems`; `done` on the last. */
  private sendSeed(entry: Entry): void {
    if (entry.id === null) return;
    const rows = this.options.seed?.(entry.id) ?? [];
    const size = PROVIDER_V2_LIMITS.batchItems;
    if (rows.length === 0) {
      this.sendNote(entry, "sessions.seed", { sessions: [], done: true });
      return;
    }
    for (let at = 0; at < rows.length; at += size) {
      this.sendNote(entry, "sessions.seed", {
        sessions: rows.slice(at, at + size),
        done: at + size >= rows.length,
      });
    }
  }

  private async runStart(entry: Entry, gen: number): Promise<void> {
    try {
      await this.callEntry(entry, "start", {}, this.startMs);
    } catch (error) {
      if (entry.gen !== gen || entry.off || this.stopping) return;
      const code = error instanceof ProviderCallError ? error.code : "internal";
      if (code === "gone") return;
      this.switchOff(entry, code === "timeout" ? "start_timeout" : "start_failed");
      return;
    }
    if (entry.gen !== gen || entry.off || this.stopping) return;
    entry.state = "on";
    this.publish(entry);
    this.matcher.invalidateProvider(entry.id ?? "");
    this.startPing(entry);
    if (entry.transport === "worker" && entry.resume) await this.settleResumed(entry, gen);
  }

  /**
   * FB-94: asks a `resume` worker for its picture and settles what it did not confirm; events it
   * sends arrive before its answer. A first-party plugin on the core's thread settles its own.
   */
  private async settleResumed(entry: Entry, gen: number): Promise<void> {
    try {
      await this.callEntry(
        entry,
        "reconcile",
        { trigger: "start", budgetMs: RESUME_BUDGET_MS },
        RESUME_BUDGET_MS + RECONCILE_SLACK_MS,
      );
    } catch (error) {
      this.log.info("provider_worker_reconcile_failed", {
        provider: entry.id,
        code: error instanceof ProviderCallError ? error.code : "internal",
      });
    }
    if (entry.gen !== gen || entry.off || this.stopping || entry.id === null) return;
    this.resumed(entry, entry.id);
  }

  private markStarted(entry: Entry): void {
    entry.state = "on";
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    this.publish(entry);
    // FB-94: a v1 plugin has no `reconcile`: what it reported by `started` is its picture.
    if (entry.resume && entry.id !== null) this.resumed(entry, entry.id);
  }

  private resumed(entry: Entry, id: string): void {
    entry.resuming = false;
    entry.windowStart = this.now();
    entry.windowCount = 0;
    this.options.onResumed?.(id, new Set(entry.sessions.keys()));
  }

  /** Resolves when the entry's id is accepted or it is switched off, or after `ms`. */
  private settledOrOff(entry: Entry, ms: number): Promise<void> {
    if (entry.id !== null || entry.off) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref();
      entry.settledWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Terminates the plugin, puts its sessions asleep and logs one line; once per plugin. */
  private switchOff(entry: Entry, reason: string, claimedId?: string): void {
    if (this.stopping || entry.off) return;
    entry.off = true;
    entry.state = "off";
    entry.offReason = reason;
    // Nobody is left to take them back.
    entry.notices.clear();
    entry.gen += 1;
    for (const timer of [entry.timer, entry.restartTimer]) {
      if (timer) clearTimeout(timer);
    }
    // Writes queued just before the switch-off are not lost.
    this.flushStorage(entry);
    entry.timer = entry.restartTimer = null;
    this.stopHealth(entry);
    this.failPending(entry, "gone");
    if (entry.worker) void entry.worker.terminate();
    if (entry.id === null && claimedId) entry.pendingId = claimedId;
    const provider = entry.id ?? entry.pendingId;
    this.log.warn("provider_off", { index: entry.index, provider, reason });
    for (const waiter of entry.settledWaiters.splice(0)) waiter();
    if (entry.id !== null) {
      entry.sessions.clear();
      this.options.onOff(entry.id);
      this.publish(entry);
    } else if (entry.instance) {
      // It is listed before it says hello, so its end shows too.
      this.publish(entry);
    } else if (entry.resume && !entry.required) {
      // FB-94: its sessions were kept live for it and it will not come. Not when another plugin
      // has that id, and not for a required one: the core stops, the next start (or the release
      // before) needs its sessions as they are.
      const declared = entry.resolved?.meta.id;
      const held = this.entries.some(
        (other) =>
          other !== entry &&
          !other.off &&
          (other.instance?.instance ?? other.id ?? other.pendingId ?? other.resolved?.meta.id) ===
            declared,
      );
      if (declared !== undefined && !held) this.options.onOff(declared);
    }
    this.settle();
  }

  // --- events ----------------------------------------------------------------------------

  private onV1Report(entry: Entry, raw: unknown): void {
    if (entry.id === null) return;
    const parsed = ProviderReport.safeParse(raw);
    if (!parsed.success) {
      if (!entry.reportInvalidLogged) {
        entry.reportInvalidLogged = true;
        this.log.warn("provider_report_invalid", { provider: entry.id });
      }
      return;
    }
    const adapted = adaptV1Report(parsed.data);
    if (adapted.ev === "session.upsert") this.applyUpsert(entry, adapted.data);
    else this.applyEnded(entry, adapted.data);
  }

  private invalid(entry: Entry, ev: string, code = "provider_event_invalid"): void {
    const key = `${code}:${ev}`;
    if (entry.invalidSeen.has(key)) return;
    entry.invalidSeen.add(key);
    this.log.warn(code, { provider: entry.id, ev });
  }

  private onEvent(entry: Entry, message: unknown): void {
    if (entry.id === null) return;
    const envelope = EventMessage.safeParse(message);
    if (!envelope.success) {
      this.invalid(entry, "(envelope)");
      return;
    }
    const { ev, data } = envelope.data;
    if (!Object.hasOwn(EventSchemas, ev)) {
      this.invalid(entry, ev.slice(0, 64));
      return;
    }
    const name = ev as EventName;
    if (Buffer.byteLength(JSON.stringify(data)) > PROVIDER_V2_LIMITS.eventBytes) {
      this.invalid(entry, name, "provider_event_too_large");
      return;
    }
    const parsed = EventSchemas[name].safeParse(data);
    if (!parsed.success) {
      this.invalid(entry, name);
      return;
    }
    try {
      this.apply(entry, name, parsed.data as Record<string, unknown>);
    } catch (error) {
      // Delivery runs in a bare microtask: an error here would end the core.
      this.log.error("provider_event_failed", {
        provider: entry.id,
        ev: name,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  private apply(entry: Entry, ev: EventName, data: Record<string, unknown>): void {
    const id = entry.id;
    if (id === null) return;
    switch (ev) {
      case "session.upsert":
        this.applyUpsert(entry, data as z.infer<(typeof EventSchemas)["session.upsert"]>);
        return;
      case "session.ended":
        this.applyEnded(entry, data as z.infer<(typeof EventSchemas)["session.ended"]>);
        return;
      case "session.batch":
        this.applyBatch(entry, data as z.infer<(typeof EventSchemas)["session.batch"]>);
        return;
      case "notice": {
        const notice = data as z.infer<(typeof EventSchemas)["notice"]>;
        if (notice.active) {
          entry.notices.set(notice.code, {
            code: notice.code,
            tone: notice.tone,
            ...(notice.args ? { args: notice.args } : {}),
          });
        } else {
          entry.notices.delete(notice.code);
        }
        this.publish(entry);
        return;
      }
      case "capabilities.changed":
        entry.capabilities = (
          data as z.infer<(typeof EventSchemas)["capabilities.changed"]>
        ).capabilities;
        this.publish(entry);
        return;
      case "usage.updated":
        entry.usage = data as UsageSnapshot;
        this.options.onUsage?.(id, entry.usage);
        return;
      case "storage.put":
        this.storagePut(entry, data.key as string, data.value);
        return;
      case "storage.delete":
        this.storageDelete(entry, data.key as string);
        return;
      case "link.changed": {
        if (!entry.machine) {
          this.invalid(entry, ev);
          return;
        }
        const status = data as unknown as MachineLinkStatus;
        if (entry.link?.link !== status.link) {
          this.log.info("machine_link", { provider: id, link: status.link });
        }
        entry.link = status;
        this.publish(entry);
        return;
      }
      case "road.refused":
        if (!entry.machine) {
          this.invalid(entry, ev);
          return;
        }
        this.options.onRoadRefused?.(id, (data as EventData<"road.refused">).via);
        return;
      case "texts.changed":
        if (!entry.machine) {
          this.invalid(entry, ev);
          return;
        }
        entry.texts = (data as EventData<"texts.changed">).texts;
        this.publish(entry);
        return;
      case "projects.report":
        if (!entry.ownsProjects) {
          this.invalid(entry, ev);
          return;
        }
        this.options.onProjects?.(id, data as EventData<"projects.report">);
        return;
      case "load.sample":
        entry.loadCpuMs += (data.cpuMs as number | null | undefined) ?? 0;
        if (this.isFirstParty(entry)) {
          this.options.onLoad?.(id, data as EventData<"load.sample">);
        }
        return;
      case "health.changed":
        if (!this.isFirstParty(entry)) {
          this.invalid(entry, ev);
          return;
        }
        this.options.onHealth?.(id, data as EventData<"health.changed">);
        return;
      case "log":
        this.writeLog(entry, id, data as EventData<"log">);
        return;
      default: {
        const forwarded =
          typeof data.sessionId === "string"
            ? { ...data, sessionId: this.coreSessionId(id, data.sessionId) }
            : data;
        this.options.onEvent?.(id, ev, forwarded);
      }
    }
  }

  private isFirstParty(entry: Entry): boolean {
    return entry.resolved?.firstParty === true && entry.instance === null;
  }

  /**
   * FB-94: a plugin's log line. A string that is no code (`LOG_CODE`) is left out. A first-party
   * line keeps its event name; any other plugin's is marked as a plugin's and rate limited.
   */
  private writeLog(entry: Entry, id: string, data: EventData<"log">): void {
    const fields: LogFields = {};
    for (const [key, value] of Object.entries(data.fields ?? {})) {
      // The line's own keys are the logger's.
      if (key === "at" || key === "level" || key === "event") continue;
      if (typeof value === "string" && !LOG_CODE.test(value)) continue;
      fields[key] = value;
    }
    if (this.isFirstParty(entry)) {
      this.log[data.level](data.event, fields);
      return;
    }
    const at = this.now();
    if (at - entry.logStart > FLOOD_WINDOW_MS) {
      entry.logStart = at;
      entry.logCount = 0;
    }
    entry.logCount += 1;
    if (entry.logCount > PROVIDER_V2_LIMITS.logLinesPer10s) {
      if (entry.logCount === PROVIDER_V2_LIMITS.logLinesPer10s + 1) {
        this.log.warn("plugin_log_limited", { provider: id });
      }
      return;
    }
    this.log[data.level]("plugin_log", { ...fields, provider: id, pluginEvent: data.event });
  }

  private applyUpsert(entry: Entry, data: z.infer<(typeof EventSchemas)["session.upsert"]>): void {
    const id = entry.id;
    if (id === null) return;
    const item = this.upsertItem(entry, data);
    if (!item) return;
    this.options.onSession({
      provider: id,
      kind: "upsert",
      sessionId: item.sessionId,
      data: item.data,
      ...(item.apply ? { apply: item.apply } : {}),
    });
  }

  /** One `session.upsert` as the roster takes it; null (and one warning) for an unplaceable first upsert. */
  private upsertItem(
    entry: Entry,
    data: z.infer<(typeof EventSchemas)["session.upsert"]>,
    /** Ids an earlier item of the same batch already places (so a follow-up item is not "first"). */
    placed?: Set<string>,
  ): Extract<ProviderBatchItem, { kind: "upsert" }> | null {
    const id = entry.id;
    if (id === null) return null;
    const coreId = this.coreSessionId(id, data.sessionId);
    if (data.applied !== undefined) {
      this.options.onApplied?.(id, coreId, data.applied);
      // Nothing else to apply: it may be heard before the session's first facts.
      if (Object.keys(data).every((key) => key === "sessionId" || key === "applied")) return null;
    }
    if (!entry.sessions.has(coreId) && !placed?.has(coreId)) {
      const known = this.options.knowsSession?.(coreId) ?? false;
      if (!known && (data.cwd === undefined || data.state === undefined)) {
        this.invalid(entry, "session.upsert");
        return null;
      }
    }
    placed?.add(coreId);
    const item = upsertItemOf(
      entry.sessions,
      coreId,
      // Only another computer says how many files it has; here the core counts them itself.
      entry.machine ? data : { ...data, artifactCount: undefined },
      () => this.now(),
    );
    // FB-83: only such a package may say where a session belongs, and all of its sessions are
    // another computer's, whatever an event leaves out.
    if (entry.ownsProjects) {
      item.data.machine = {
        ...(data.projectRemoteId !== undefined ? { projectRemoteId: data.projectRemoteId } : {}),
        ...(data.relativeCwd !== undefined ? { relativeCwd: data.relativeCwd } : {}),
        ...(data.removedByUser !== undefined ? { removedByUser: data.removedByUser } : {}),
        ...(data.seenTurnEndAt !== undefined
          ? { seenTurnEndAt: Date.parse(data.seenTurnEndAt) }
          : {}),
      };
    }
    return item;
  }

  private applyEnded(entry: Entry, data: z.infer<(typeof EventSchemas)["session.ended"]>): void {
    const id = entry.id;
    if (id === null) return;
    const item = this.endedItem(entry, data);
    if (!item) return;
    this.options.onSession({
      provider: id,
      kind: "ended",
      sessionId: item.sessionId,
      data: item.data,
      ...(item.apply ? { apply: item.apply } : {}),
    });
  }

  private endedItem(
    entry: Entry,
    data: z.infer<(typeof EventSchemas)["session.ended"]>,
  ): Extract<ProviderBatchItem, { kind: "ended" }> | null {
    const id = entry.id;
    if (id === null) return null;
    const sessionId = this.coreSessionId(id, data.sessionId);
    return endedItemOf(entry.sessions, sessionId, data);
  }

  /** P4b-1: one `session.batch` is one change for the core (one transaction, one origin). */
  private applyBatch(entry: Entry, data: z.infer<(typeof EventSchemas)["session.batch"]>): void {
    const id = entry.id;
    if (id === null) return;
    const items: ProviderBatchItem[] = [];
    const placed = new Set<string>();
    for (const item of data.items) {
      const built =
        "upsert" in item
          ? this.upsertItem(entry, item.upsert, placed)
          : this.endedItem(entry, item.ended);
      if (built) items.push(built);
    }
    let failed: readonly string[] = [];
    let thrown: { error: unknown } | null = null;
    try {
      failed =
        this.options.onSession({
          provider: id,
          kind: "batch",
          origin: data.origin
            ? {
                source: data.origin.source,
                at: Date.parse(data.origin.at),
                settle: data.origin.settle === true,
                ...(data.origin.sampled === false ? { sampled: false as const } : {}),
              }
            : null,
          items,
        }) ?? [];
    } catch (error) {
      // The whole batch failed (a refused store write is not this: `commitChanges` logs it).
      thrown = { error };
      failed = items.map((item) => item.sessionId);
    }
    this.askResend(
      entry,
      items.map((item) => item.sessionId),
      failed,
    );
    if (thrown) throw thrown.error;
  }

  /**
   * P4b-3: asks the plugin to send the sessions it failed to apply again, once each until an
   * apply of the session succeeds; never while the core stops or is muted.
   */
  private askResend(entry: Entry, applied: readonly string[], failed: readonly string[]): void {
    const failedSet = new Set(failed);
    for (const coreId of applied) {
      if (!failedSet.has(coreId)) entry.resendAsked.delete(coreId);
    }
    if (this.stopping || this.muted || entry.id === null) return;
    const ask: string[] = [];
    for (const coreId of failedSet) {
      if (entry.resendAsked.has(coreId)) continue;
      const own = this.ownSessionId(entry.id, coreId);
      if (own === null) continue;
      entry.resendAsked.add(coreId);
      ask.push(own);
    }
    const size = PROVIDER_V2_LIMITS.batchItems;
    for (let at = 0; at < ask.length; at += size) {
      this.sendNote(entry, "sessions.resend", { sessionIds: ask.slice(at, at + size) });
    }
  }

  private viewOf(entry: Entry): ProviderView {
    const settings = this.options.settings;
    return memoryView(
      entry.sessions,
      settings
        ? (coreId, modelRead, effortRead) =>
            entry.id === null ? undefined : settings(entry.id, coreId, modelRead, effortRead)
        : undefined,
    );
  }

  /** FB-94: `manifest.hub` of a connected plugin. */
  traits(provider: string): NonNullable<Manifest["hub"]> {
    return this.find(provider)?.manifest?.hub ?? {};
  }

  // --- storage (write-behind, AD-105) ----------------------------------------------------

  private storagePut(entry: Entry, key: string, value: unknown): void {
    const json = JSON.stringify(value);
    const bytes = json === undefined ? 0 : Buffer.byteLength(json);
    const before = entry.storageKeys.get(key);
    let refused: string | null = null;
    if (json === undefined) refused = "bad_value";
    else if (bytes > PROVIDER_V2_LIMITS.storageValueBytes) refused = "value_too_large";
    else if (
      before === undefined &&
      entry.storageKeys.size >= PROVIDER_V2_LIMITS.storageKeysPerPlugin
    ) {
      refused = "too_many_keys";
    } else if (
      entry.storageBytes - (before ?? 0) + bytes >
      PROVIDER_V2_LIMITS.storageBytesPerPlugin
    ) {
      refused = "storage_full";
    }
    if (refused !== null || json === undefined) {
      this.log.warn("provider_storage_refused", { provider: entry.id, code: refused });
      return;
    }
    entry.storageBytes += bytes - (before ?? 0);
    entry.storageKeys.set(key, bytes);
    this.queueStorage(entry, key, json);
  }

  private storageDelete(entry: Entry, key: string): void {
    const before = entry.storageKeys.get(key);
    if (before === undefined) return;
    entry.storageBytes -= before;
    entry.storageKeys.delete(key);
    this.queueStorage(entry, key, null);
  }

  private queueStorage(entry: Entry, key: string, json: string | null): void {
    if (!this.options.storage) return;
    entry.storageQueue.set(key, json);
    if (entry.storageTimer) return;
    entry.storageTimer = setTimeout(() => {
      entry.storageTimer = null;
      this.flushStorage(entry);
    }, STORAGE_FLUSH_MS);
    entry.storageTimer.unref();
  }

  /** Writes what a plugin put since the last write; a failing store is logged, never thrown. */
  flushStorage(entry: Entry | string): void {
    const target = typeof entry === "string" ? this.find(entry) : entry;
    const storage = this.options.storage;
    if (!target || !storage || target.id === null) return;
    if (target.storageTimer) clearTimeout(target.storageTimer);
    target.storageTimer = null;
    const queue = target.storageQueue;
    target.storageQueue = new Map();
    for (const [key, json] of queue) {
      try {
        if (json === null) storage.delete(target.id, key);
        else storage.put(target.id, key, json, this.now());
      } catch (error) {
        this.log.warn("provider_storage_failed", {
          provider: target.id,
          code: String((error as { code?: unknown }).code ?? "unknown"),
        });
      }
    }
  }

  /** Writes every plugin's pending storage now (tests and shutdown). */
  flushAllStorage(): void {
    for (const entry of this.entries) this.flushStorage(entry);
  }

  // --- ops -------------------------------------------------------------------------------

  private sendNote(entry: Entry, op: string, args: Record<string, unknown>): void {
    try {
      entry.end?.send({ t: "note", op, args });
    } catch {
      // The transport is gone; the exit handler decides what that means.
    }
  }

  private failPending(entry: Entry, code: string): void {
    const pending = [...entry.pending.values()];
    entry.pending.clear();
    for (const op of pending) {
      clearTimeout(op.timer);
      op.reject(new ProviderCallError(code));
    }
  }

  private onResult(entry: Entry, message: unknown): void {
    const parsed = ResultMessage.safeParse(message);
    if (!parsed.success) return;
    const result = parsed.data;
    const op = entry.pending.get(result.id);
    if (!op) return;
    entry.pending.delete(result.id);
    clearTimeout(op.timer);
    if (result.ok) {
      op.resolve(result.value);
    } else {
      op.reject(
        new ProviderCallError(result.code, result.message, {
          details: result.details,
          retryable: result.retryable,
        }),
      );
    }
  }

  private callEntry(
    entry: Entry,
    op: string,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (!entry.end || entry.off) {
        reject(new ProviderCallError("gone"));
        return;
      }
      entry.nextOpId += 1;
      const id = entry.nextOpId;
      const timer = setTimeout(
        () => {
          entry.pending.delete(id);
          const error = new ProviderCallError("timeout");
          if (LATE_OPS.has(op) && !entry.machine) {
            error.late = new Promise((lateResolve, lateReject) => {
              const giveUp = setTimeout(() => {
                entry.pending.delete(id);
                lateReject(new ProviderCallError("timeout"));
              }, LATE_ANSWER_MS);
              giveUp.unref();
              entry.pending.set(id, { resolve: lateResolve, reject: lateReject, timer: giveUp });
            });
            // Whoever asked may not listen.
            error.late.catch(() => undefined);
          }
          reject(error);
        },
        Math.max(1, timeoutMs),
      );
      timer.unref();
      entry.pending.set(id, { resolve, reject, timer });
      try {
        entry.end.send({ t: "op", id, op, args });
      } catch {
        entry.pending.delete(id);
        clearTimeout(timer);
        reject(new ProviderCallError("internal"));
      }
    });
  }

  private timeoutFor(entry: Entry, op: OpName, explicit?: number): number {
    if (explicit !== undefined) return explicit;
    const fixed = OP_TIMEOUT_MS[op as keyof typeof OP_TIMEOUT_MS];
    if (typeof fixed === "number") return fixed;
    // FB-83 R5: a command for another computer has its own deadline in the plugin, below these.
    if (entry.machine && MACHINE_COMMAND_OPS.has(op)) {
      return op === "session.launch" || op === "session.continue"
        ? MACHINE_LAUNCH_TIMEOUT_MS
        : MACHINE_COMMAND_TIMEOUT_MS;
    }
    const options = entry.id === null ? undefined : this.options.providerOptions[entry.id];
    if (op === "session.launch" || op === "session.continue") {
      // The plugin's own launch deadline starts after its prechecks and a take-over (up to 15 s).
      return (numberOption(options, "launchTimeoutMs") ?? DEFAULT_LAUNCH_TIMEOUT_MS) + 20_000;
    }
    // A margin over the plugin's own host timeout, so its answer (not ours) reports the failure.
    return (
      (numberOption(options, "hostCommandTimeoutMs") ?? DEFAULT_HOST_COMMAND_TIMEOUT_MS) + 2_000
    );
  }

  /**
   * One op of a plugin: the validated value, or a `ProviderCallError` (the plugin's own code,
   * `timeout`, `gone`, `invalid_result`, `too_large`, `unknown_provider`). The gateway maps the
   * code to an API error (AD-106).
   */
  async call<O extends OpName>(
    provider: string,
    op: O,
    args: OpArgs<O>,
    options: { timeoutMs?: number } = {},
  ): Promise<OpValue<O>> {
    const entry = this.find(provider);
    if (!entry) throw new ProviderCallError("unknown_provider");
    if (entry.protocol !== 2 || entry.transport === "builtin")
      throw new ProviderCallError("unknown_op");
    if (entry.off || (entry.state !== "on" && entry.state !== "starting")) {
      // Nothing was sent to the plugin: the caller may say so.
      throw new ProviderCallError("gone", undefined, { details: { sent: false } });
    }
    const started = this.now();
    const checked = (value: unknown): OpValue<O> => {
      if (
        value !== undefined &&
        Buffer.byteLength(JSON.stringify(value) ?? "") > PROVIDER_V2_LIMITS.resultBytes
      ) {
        this.log.warn("provider_result_invalid", { provider, op, code: "too_large" });
        throw new ProviderCallError("too_large");
      }
      const candidate = value === undefined && NO_VALUE_OPS.has(op) ? {} : value;
      const parsed = OpSchemas[op].value.safeParse(candidate);
      if (!parsed.success) {
        this.log.warn("provider_result_invalid", { provider, op, code: "invalid_result" });
        throw new ProviderCallError("invalid_result");
      }
      return parsed.data as OpValue<O>;
    };
    let value: unknown;
    try {
      value = await this.callEntry(
        entry,
        op,
        args as Record<string, unknown>,
        this.timeoutFor(entry, op, options.timeoutMs),
      );
    } catch (error) {
      const code = error instanceof ProviderCallError ? error.code : "internal";
      this.log.info("provider_op_failed", {
        provider,
        op,
        code,
        durationMs: this.now() - started,
      });
      if (error instanceof ProviderCallError && error.late !== undefined) {
        error.late = error.late.then(checked);
        error.late.catch(() => undefined);
      }
      throw error;
    }
    return checked(value);
  }

  /**
   * A one-way note to a connected v2 plugin (P5: `conversation.watch`). Core session ids are
   * the caller's concern: pass the plugin's own id (`ownSessionId`). Silently dropped while the
   * plugin is off or gone.
   */
  note<N extends NoteName>(provider: string, op: N, args: NoteArgs<N>): void {
    const entry = this.find(provider);
    if (entry?.protocol !== 2 || entry.off || entry.id === null) return;
    if (entry.state !== "on" && entry.state !== "starting") return;
    this.sendNote(entry, op, args as Record<string, unknown>);
  }

  /** The projects changed: markers are matched again and every plugin hears `projects.set`. */
  projectsChanged(): void {
    this.matcher.invalidate();
    for (const entry of this.entries) {
      if (entry.protocol === 2 && !entry.off && entry.id !== null) {
        this.sendNote(entry, "projects.set", { projects: this.projectsFor(entry) });
      }
    }
  }

  /** AD-111: the project's root holds one of the provider's `projectMarkers`. */
  markersMatch(projectId: string, provider: string): boolean {
    return this.matcher.matches(projectId, provider);
  }

  // --- reads -----------------------------------------------------------------------------

  private find(provider: string): Entry | undefined {
    return this.entries.find((entry) => entry.id === provider && !entry.resolveFailed);
  }

  /** FB-83 R6: the files another computer reports for this session; undefined: none reported. */
  artifactCountOf(coreSessionId: string): number | undefined {
    for (const entry of this.entries) {
      if (!entry.machine) continue;
      const count = entry.sessions.get(coreSessionId)?.artifactCount;
      if (count !== undefined) return count;
    }
    return undefined;
  }

  /** FB-83: a first-party `machine` package: its ops go to another computer. */
  isMachine(provider: string): boolean {
    return this.find(provider)?.machine === true;
  }

  /** The one provider whose session ids carry no prefix; null when none is listed. */
  unprefixedProvider(): string | null {
    const entry = this.entries.find((one) => one.unprefixed && !one.resolveFailed);
    return entry?.id ?? entry?.resolved?.meta.id ?? null;
  }

  has(provider: string): boolean {
    return this.find(provider) !== undefined;
  }

  /** The plugin's capabilities while it is connected and not off; null otherwise. */
  capabilities(provider: string): ProviderCapabilities | null {
    const entry = this.find(provider);
    return entry && !entry.off ? entry.capabilities : null;
  }

  /** The core's id of a plugin's own session id (AD-104). */
  coreSessionId(provider: string, ownId: string): string {
    return this.find(provider)?.unprefixed ? ownId : `${provider}:${ownId}`;
  }

  /** A plugin's own id of a core session id; null when the id is not this provider's. */
  ownSessionId(provider: string, coreId: string): string | null {
    if (this.find(provider)?.unprefixed) return coreId;
    const prefix = `${provider}:`;
    return coreId.startsWith(prefix) ? coreId.slice(prefix.length) : null;
  }

  /** The plugin's last usage snapshot (memory only), or null. */
  usage(provider: string): UsageSnapshot | null {
    return this.find(provider)?.usage ?? null;
  }

  /** FB-49 P8: adopts a snapshot a refresh op returned (null clears it) and tells `onUsage`. */
  setUsage(provider: string, usage: UsageSnapshot | null): void {
    const entry = this.find(provider);
    if (entry === undefined) return;
    entry.usage = usage;
    this.options.onUsage?.(provider, usage);
  }

  /** CPU ms the plugin reported for its children (`load.sample`), for the hub load budget. */
  loadCpuMs(provider: string): number {
    return this.find(provider)?.loadCpuMs ?? 0;
  }

  private infoOf(entry: Entry): ProviderInfo | null {
    if (entry.builtin) return { ...entry.builtin, state: entry.state };
    const id = entry.id ?? entry.instance?.instance ?? null;
    const name = entry.name ?? (entry.instance ? INSTANCE_NAME : null);
    if (id === null || name === null) return null;
    const machine = this.machineOf(entry);
    return {
      id,
      name,
      ...(machine ? { machine } : {}),
      version: entry.manifest?.version ?? "1",
      state: entry.state,
      capabilities: entry.capabilities,
      texts: entry.texts ?? entry.manifest?.texts ?? {},
      notices: [...entry.notices.values()],
    };
  }

  private publish(entry: Entry): void {
    const info = entry.removed ? null : this.infoOf(entry);
    if (info) this.options.onProviderUpdated?.(info);
  }

  /** `Snapshot.providers`: every provider whose id is known, in config order. */
  info(): ProviderInfo[] {
    const infos: ProviderInfo[] = [];
    for (const entry of this.entries) {
      const info = this.infoOf(entry);
      if (info) infos.push(info);
    }
    return infos;
  }

  /** `GET /admin/v1/providers`: every entry, including the ones that never came up. */
  adminInfo(): AdminProviderRow[] {
    return this.entries.map((entry) => ({
      index: entry.index,
      id: entry.id ?? entry.pendingId ?? entry.instance?.instance ?? null,
      name: entry.name,
      version: entry.builtin
        ? entry.builtin.version
        : (entry.manifest?.version ?? (entry.protocol === 1 ? "1" : null)),
      api: entry.protocol,
      agent: entry.manifest?.agent.name ?? null,
      state: entry.state,
      offReason: entry.offReason,
    }));
  }
}
