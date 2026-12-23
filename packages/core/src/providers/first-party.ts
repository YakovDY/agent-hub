/**
 * FB-49 P4, FB-94: everything the core still does for one first-party plugin only, Claude's
 * (`@agent-hub/provider-claude`), in one file. The core never imports the package: it names it in
 * `providers`, the runtime loads it inline and hands it `ClaudeCoreDeps` as the second argument of
 * `connect`; the plugin builds its parts from them (`prepare` binds the hook port, `reconcile` and
 * `start` drive the sources) and gives the core back a `ClaudeWiring` through `expose` for what the
 * API still needs; health, log lines, load samples, the census, its folders and the hook port go
 * through the provider protocol instead. The wiring is typed with core-side ports, so the package
 * depends on the core and never the reverse (no project-reference cycle). `firstPartyBridge` is the
 * core's side of it. Later FB-94 stories replace each part with protocol messages and delete this file.
 */
import { type EffortLevel, ErrorCodes } from "@agent-hub/contract";
import type { SendOutcome } from "../api/steer-ports.ts";
import type { Config } from "../config.ts";
import type { AttentionRequests } from "../domain/attention/requests.ts";
import type { Root } from "../domain/membership.ts";
import type { Metrics } from "../domain/metrics/index.ts";
import type { Roster, Change as StoreChange } from "../domain/roster.ts";
import type { SessionSettings } from "../domain/session-settings.ts";
import type { WatchdogApi } from "../domain/watchdog/watchdog.ts";
import type { EventBus } from "../events/bus.ts";
import type { Db } from "../store/db.ts";
import { declaredProviders } from "./runtime/resolve.ts";

/** What the core hands the Claude plugin when it connects it. */
export interface ClaudeCoreDeps {
  config: Config;
  /** `AGENT_HUB_PORT_OFFSET`: added to the plugin's own port, as to the API's. */
  portOffset: number;
  /** `AGENT_HUB_HOOK_RECORD_DIR`: hook record mode, or null. */
  hookRecordDir: string | null;
  db: Db;
  bus: EventBus;
  epoch: string;
  roster: Roster;
  roots: () => readonly Root[];
  metrics: Metrics;
  attentionRequests: AttentionRequests;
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
  readonly watchdog: WatchdogPort;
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
    watchdog: {
      counts: () => ({ running: 0, silent: 0, flagged: 0 }),
      summaries: () => [],
      republish: () => {},
      reconcile: () => {},
      askStatus: async () => refused,
      markFalseAlarm: () => ({ ok: false, status: 404, code: ErrorCodes.sessionNotFound }),
    },
    sessionsCommitted: () => {},
    modelName: (_sessionId, modelId) => modelId,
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

export function firstPartyBridge(
  core: Omit<ClaudeCoreDeps, "expose">,
  sessionSettings: SessionSettings,
) {
  let exposed: ClaudeWiring | null = null;
  const absent = absentClaudeWiring();
  /** Whose `applied` each session's is, and the name its plugin gave the model. */
  const reported = new Map<
    string,
    { provider: string; model: { value: string; displayName: string } | null }
  >();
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
    /** True when the committed sessions are the bridged plugin's: its observers took them. */
    sessionsCommitted(provider: string, changes: readonly StoreChange[]): boolean {
      if (!isBridged(provider)) return false;
      exposed?.sessionsCommitted(changes);
      return true;
    },
    /** `session.upsert.applied` of any plugin. */
    applied(
      provider: string,
      coreId: string,
      applied: {
        model: { value: string; displayName: string } | null;
        effort: EffortLevel | null;
      } | null,
    ): void {
      if (applied === null) {
        reported.delete(coreId);
        sessionSettings.hostEnded(coreId);
        return;
      }
      reported.set(coreId, { provider, model: applied.model });
      sessionSettings.hostReported(coreId, {
        model: applied.model?.value ?? null,
        effort: applied.effort,
      });
    },
    /** A plugin is off: what its processes reported no longer holds. */
    providerOff(provider: string): void {
      for (const [coreId, held] of reported) {
        if (held.provider !== provider) continue;
        reported.delete(coreId);
        sessionSettings.hostEnded(coreId);
      }
    },
    /**
     * Model and effort of the wire, composed with the hub's records: for a session whose plugin
     * says what its process applies, and for the bridged plugin's. Else the plugin's own values.
     */
    settings(
      provider: string,
      coreId: string,
      modelRead: string | null,
      effortRead: string | null,
    ) {
      const held = reported.get(coreId);
      const bridged = isBridged(provider);
      if (!bridged && held === undefined) return undefined;
      const wire = sessionSettings.wire(coreId, modelRead, effortRead, (id) => {
        // Claude's names depend on its project's model list, read when the wire is made.
        if (bridged) return exposed?.modelName(coreId, id) ?? id;
        return held?.model?.value === id ? held.model.displayName : id;
      });
      if (bridged || held?.model !== null || wire.model?.value !== modelRead) return wire;
      // The model is the one the plugin read: it keeps the plugin's own name for it.
      const { model: _read, ...rest } = wire;
      return rest;
    },
  };
}
