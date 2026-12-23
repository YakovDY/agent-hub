/**
 * FB-49 P4, FB-94: everything the core still does for one first-party plugin only, Claude's
 * (`@agent-hub/provider-claude`), in one file. The core never imports the package: it names it in
 * `providers`, the runtime loads it inline and hands it `ClaudeCoreDeps` as the second argument of
 * `connect`; the plugin builds its parts from them (`prepare` binds the hook port, `reconcile` and
 * `start` drive the sources) and gives the core back a `ClaudeWiring` through `expose` for what the
 * API still needs. The wiring is typed with core-side ports, so the package depends on the core and
 * never the reverse (no project-reference cycle). `firstPartyBridge` is the core's side of it. Later
 * FB-94 stories replace each part with protocol messages and delete this file.
 */
import { type AdminCensus, DEFAULT_HEALTH, ErrorCodes, type Health } from "@agent-hub/contract";
import type { LauncherPort, PluginChannel, SenderPort, SendOutcome } from "../api/steer-ports.ts";
import type { Config } from "../config.ts";
import type { AttentionRequests } from "../domain/attention/requests.ts";
import type { ProjectHistory } from "../domain/history.ts";
import type { Root } from "../domain/membership.ts";
import type { Metrics } from "../domain/metrics/index.ts";
import type { Roster, Change as StoreChange } from "../domain/roster.ts";
import type { SessionSettings } from "../domain/session-settings.ts";
import type { TranscriptReader } from "../domain/transcript.ts";
import type { UploadService } from "../domain/uploads.ts";
import type { WatchdogApi } from "../domain/watchdog/watchdog.ts";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import type { HomePaths } from "../settings.ts";
import type { Db } from "../store/db.ts";
import { declaredProviders } from "./runtime/resolve.ts";

/** What the core hands the Claude plugin when it connects it. */
export interface ClaudeCoreDeps {
  config: Config;
  /** `AGENT_HUB_PORT_OFFSET`: added to the plugin's own port, as to the API's. */
  portOffset: number;
  paths: HomePaths;
  /** `AGENT_HUB_DEV`: the dev core (session host from sources). */
  dev: boolean;
  /** `AGENT_HUB_HOOK_RECORD_DIR`: hook record mode, or null. */
  hookRecordDir: string | null;
  log: Logger;
  db: Db;
  bus: EventBus;
  epoch: string;
  roster: Roster;
  roots: () => readonly Root[];
  metrics: Metrics;
  uploads: UploadService;
  attentionRequests: AttentionRequests;
  sessionSettings: SessionSettings;
  /** Late-bound: the project history is built after the reconcile (`locate` for the reads). */
  history: () => ProjectHistory | null;
  /**
   * FB-49 P6b: the watchdog's status ask, sent by the core through the gateway as
   * `session.message` with origin `watchdog`. Late-bound: the gateway is built after the plugin.
   */
  watchdogAsk: (sessionId: string, text: string) => Promise<SendOutcome>;
  /** The plugin hands its wiring back once `prepare` has built it. */
  expose: (wiring: ClaudeWiring) => void;
}

/** The subagent watchdog as the core's reconcile and the roster counters use it. */
export interface WatchdogPort extends WatchdogApi {
  /** Settles tracked subagents (reconcile step "subagents"). */
  reconcile(): void;
}

/** What the core still reads from the Claude plugin after `prepare` (P5/P6 remove each). */
export interface ClaudeWiring {
  /** The bound hook port (`core_ready`, admin status). */
  readonly hookPort: number;
  /** The line of `hook.url`: where the hook script finds this core. */
  readonly hookAddress: string;
  readonly watchdog: WatchdogPort;
  readonly steer: {
    launcher: LauncherPort;
    plugin: PluginChannel;
    sender: SenderPort;
    expectInterrupt(sessionId: string): void;
  };
  readonly transcriptReader: TranscriptReader;
  /** `Health` as the Claude sessions rules see it (`agentsPoll`, `swttch`, `lastHookAt`, …). */
  health(): Health;
  setRemoteHealth(remote: Health["remote"]): void;
  /** The history read succeeded or failed (drives `health.history`). */
  historyHealth(ok: boolean): void;
  /** The in-memory title of a session (a title the SDK read), for the project history. */
  memoryTitle(sessionId: string): string | null;
  /** Wires the continue guard once the conversation service exists. */
  setContinueLocate(
    locate: (sessionId: string) => Promise<{ projectId: string; dir: string }>,
  ): void;
  /** The doctor's census read (`GET /admin/v1/census`). */
  census(): Promise<AdminCensus>;
  /**
   * P4b-2b: the core committed a Claude `session.batch` (inside the delivery microtask): its
   * changes join the plugin's post-commit observers.
   */
  sessionsCommitted(changes: readonly StoreChange[]): void;
  /** P4b-2b: the display name of a model id in the session's project (settings composition). */
  modelName(sessionId: string, modelId: string): string;
  /** Schedulers start (after the API binds). */
  start(): void;
  /** Sources stop and every held hook is released (before any listener closes, AD-52). */
  stop(): void;
  /** Releases held hooks, then closes the hook ingress. */
  closeIngress(): Promise<void>;
}

const NOT_CONNECTED = "The Claude provider is not connected.";

/**
 * The wiring while no Claude plugin is connected (AD-117: removing it from `providers`
 * disconnects it): empty reads and `unsupported` refusals, so the API answers as for a hub with
 * no agent that can launch or steer. P6 replaces the whole seam with gateway operations.
 */
export function absentClaudeWiring(): ClaudeWiring {
  const refused = {
    ok: false,
    status: 422,
    code: ErrorCodes.unsupported,
    message: NOT_CONNECTED,
  } as const;
  return {
    hookPort: 0,
    hookAddress: "",
    watchdog: {
      counts: () => ({ running: 0, silent: 0, flagged: 0 }),
      summaries: () => [],
      republish: () => {},
      reconcile: () => {},
      askStatus: async () => refused,
      markFalseAlarm: () => ({ ok: false, status: 404, code: ErrorCodes.sessionNotFound }),
    },
    steer: {
      launcher: { launch: async () => refused, continue: async () => refused },
      plugin: {
        send: async () => ({ ok: false, kind: "missing" }),
        rescan: async () => undefined,
      },
      sender: {
        channelFor: () => refused,
        viaPlugin: async () => refused,
        send: async () => refused,
      },
      expectInterrupt: () => {},
    },
    transcriptReader: { listSessions: async () => [] },
    health: () => DEFAULT_HEALTH,
    setRemoteHealth: () => {},
    historyHealth: () => {},
    memoryTitle: () => null,
    sessionsCommitted: () => {},
    modelName: (_sessionId, modelId) => modelId,
    setContinueLocate: () => {},
    census: async () => {
      throw new Error(NOT_CONNECTED);
    },
    start: () => {},
    stop: () => {},
    closeIngress: async () => {},
  };
}

const ID = "claude";

export type BridgeWiring = ClaudeWiring;

/** The provider whose attention, subagents and turns the core serves in process. */
export function isBridged(provider: string): boolean {
  return provider === ID;
}

/** The bridged provider when one of the listed packages declares it, else null. */
export function bridgedAmong(declaredIds: ReadonlyArray<string | undefined>): string | null {
  return declaredIds.includes(ID) ? ID : null;
}

export function firstPartyBridge(core: Omit<ClaudeCoreDeps, "expose">) {
  let exposed: ClaudeWiring | null = null;
  const absent = absentClaudeWiring();
  const deps: ClaudeCoreDeps = {
    ...core,
    expose: (wiring) => {
      exposed = wiring;
    },
  };
  return {
    /** The second argument of `connect`, for the one package that gets it. */
    services: (specifier: string): ClaudeCoreDeps | undefined => {
      // By what the package is, not how `providers` spells it: its name or a path.
      const [one] = declaredProviders([specifier]);
      return one?.firstParty && one.meta.id === ID ? deps : undefined;
    },
    /** The plugin's wiring after its `prepare`; else the absent stand-in (AD-117). */
    wiring: (): ClaudeWiring => exposed ?? absent,
    /** Whether the plugin is connected and prepared. */
    connected: (): boolean => exposed !== null,
    /** True when the committed sessions are the bridged plugin's: its observers took them. */
    sessionsCommitted(provider: string, changes: readonly StoreChange[]): boolean {
      if (!isBridged(provider)) return false;
      exposed?.sessionsCommitted(changes);
      return true;
    },
    /** Model and effort of the wire, composed with the hub's records (the bridged plugin only). */
    settings(
      provider: string,
      coreId: string,
      modelRead: string | null,
      effortRead: string | null,
    ) {
      if (!isBridged(provider)) return undefined;
      return core.sessionSettings.wire(
        coreId,
        modelRead,
        effortRead,
        (id) => exposed?.modelName(coreId, id) ?? id,
      );
    },
  };
}
