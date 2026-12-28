/**
 * agent-hub-core entry point. Boot order follows the arch-epic startup sequence: store →
 * hook ingress (hooks apply from here) → host links and watcher (E02 story 3) →
 * `reconcile(start)` (which links every session host) → build the API → admin socket → API
 * port → schedulers, the host watcher and the wake tick, so the first snapshot served already
 * reflects the reconcile, and `admin.sock` already listens when `/api/meta` first answers
 * (story 1.11).
 *
 * Exit codes: 0 clean shutdown, 1 fatal (config, migration, bind), 75 another core,
 * 78 store too new.
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import {
  type AdminCensus,
  CORE_BYTES_FEATURE,
  CORE_CONTROL_FEATURE,
  CORE_GATEWAY_FEATURE,
  CORE_LINK_FEATURE,
  CORE_PROJECTS_FEATURE,
  EventTypes,
  isAccountAlert,
  type Meta,
  type Snapshot,
  toTime,
} from "@agent-hub/contract";
import { fileGuard } from "@agent-hub/platform/fs";
import { installGuardsOf } from "@agent-hub/platform/interface-folder";
import { ipc } from "@agent-hub/platform/ipc";
import { detectLayout } from "@agent-hub/platform/layout";
import { startTimeOf } from "@agent-hub/platform/lifecycle";
import { applyLoginPath, loginPathApplies } from "@agent-hub/platform/login-path";
import { readUpdateFile } from "@agent-hub/platform/update-file";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";
import { buildAdmin } from "./api/admin.ts";
import { type AdminListener, listenAdmin } from "./api/admin-listen.ts";
import { type AuthState, createAuthState } from "./api/auth/state.ts";
import { foreignFrom } from "./api/depth.ts";
import { type Loopback6, listenLoopback6 } from "./api/loopback6.ts";
import { installLoseAnswers } from "./api/lose-answers.ts";
import { endpointProblem } from "./api/push/endpoint.ts";
import { PushSender, realTimers, webPushSend } from "./api/push/sender.ts";
import { ensureVapid } from "./api/push/vapid.ts";
import { buildApi } from "./api/server.ts";
import { type ControlPort, gatewayControl } from "./api/steer-control.ts";
import { checkStore } from "./check-store.ts";
import { type Config, ConfigError, loadConfig, optionKeyPath } from "./config.ts";
import { defaultProviders, REMOTE_PACKAGE } from "./config-defaults.ts";
import { writeAutoInstall } from "./config-write.ts";
import { coreOs, readCoreInfo } from "./core-info.ts";
import { ArtifactService } from "./domain/artifacts.ts";
import { gatewayDelivery, gatewayDetail } from "./domain/attention/gateway-delivery.ts";
import { AttentionRequests, MACHINE_OFFLINE } from "./domain/attention/requests.ts";
import { stampOf, systemClock } from "./domain/clock.ts";
import { ConversationService, SessionNotFound } from "./domain/conversation.ts";
import { ConversationHub } from "./domain/conversation-hub.ts";
import { DeviceName } from "./domain/device-name.ts";
import { stopFolderRunner } from "./domain/folders-child.ts";
import {
  applyProjectsReport,
  chooseForeignLook,
  type ForeignProjectsDeps,
  forgetMachineProjects,
} from "./domain/foreign-projects.ts";
import { HealthState } from "./domain/health.ts";
import { ProjectHistory } from "./domain/history.ts";
import { hubRecords } from "./domain/hub-records.ts";
import { InterfaceReader } from "./domain/interface-child.ts";
import { MachineFiles } from "./domain/machine-bytes.ts";
import { MachineProjects } from "./domain/machine-projects.ts";
import { Machines } from "./domain/machines.ts";
import { FLUSH_INTERVAL_MS, type MeasuredSignal, Metrics } from "./domain/metrics/index.ts";
import { historyProject, Owners } from "./domain/owners.ts";
import { PluginTurns } from "./domain/plugin-turns.ts";
import { Roster } from "./domain/roster.ts";
import { commitChanges } from "./domain/roster-sink.ts";
import { SessionSettings } from "./domain/session-settings.ts";
import { runSleepSweep, SLEEP_SWEEP_INTERVAL_MS } from "./domain/sleep-sweep.ts";
import { busyReason, HubUse } from "./domain/updates/busy.ts";
import { UpdateService } from "./domain/updates/service.ts";
import { bundlePorts, fetchSource } from "./domain/updates/wiring.ts";
import { UploadService } from "./domain/uploads.ts";
import { PluginSubagents, routedWatchdog } from "./domain/watchdog/plugin-subagents.ts";
import { ReportedSubagents } from "./domain/watchdog/reported-subagents.ts";
import { SubagentWatchdog, subagentKey } from "./domain/watchdog/watchdog.ts";
import { EventBus } from "./events/bus.ts";
import { ExitCode } from "./exit-codes.ts";
import { CORE_PROCESS_TITLE, checkLock, type LockInfo, removeLock, writeLock } from "./lock.ts";
import { createLogger, type Logger } from "./log.ts";
import {
  type BridgeWiring,
  bridgedAmong,
  firstPartyBridge,
  isBridged,
} from "./providers/first-party.ts";
import { ProviderGateway } from "./providers/gateway.ts";
import {
  gatewayCommandsPort,
  gatewayHistory,
  gatewayModelsPort,
} from "./providers/gateway-reads.ts";
import { LaunchService } from "./providers/launch.ts";
import { PluginEvents } from "./providers/plugin-events.ts";
import { declaredProviders, idHolders, mayBeUnprefixed } from "./providers/runtime/resolve.ts";
import { ProviderRuntime, RuntimeBootError } from "./providers/runtime/runtime.ts";
import { storedOwnSession } from "./providers/runtime/seed.ts";
import { UsageService } from "./providers/usage.ts";
import { WatchRouter } from "./providers/watch-router.ts";
import { Reconciler } from "./reconcile.ts";
import { RemoteAccessService } from "./remote-access.ts";
import { findTailscaleBin, RemoteMonitor, tailscaleExecFor } from "./remote-check.ts";
import { type HomePaths, homePaths, readSettings, SettingsError } from "./settings.ts";
import { endForeignOpenAttention } from "./store/attention.ts";
import { coreIdOf } from "./store/core-id.ts";
import { type Db, openStore, readUserVersion, StoreTooNewError, setMeta } from "./store/db.ts";
import { getDevice, toWireDevice } from "./store/devices.ts";
import { MigrationError } from "./store/migrate.ts";
import {
  folderTrustKnown,
  getForeignProject,
  getProject,
  listProjects,
  localRoot,
  markFolderTrusted,
  ownerPath,
} from "./store/projects.ts";
import {
  deleteAllProviderState,
  deleteProviderState,
  loadProviderState,
  putProviderState,
} from "./store/provider-state.ts";
import {
  deleteAllPush,
  deletePush,
  getPush,
  listPush,
  recordPushFailure,
  recordPushOk,
} from "./store/push.ts";
import { takenPortStore } from "./store/remote-port.ts";
import { RETENTION_INTERVAL_MS, runRetention } from "./store/retention.ts";
import {
  loadSessions,
  projectSessionCwds,
  removePromptlessGhosts,
  sleepProviderSessions,
} from "./store/sessions.ts";
import { WakeDetector } from "./wake.ts";

const HOUR_MS = 3_600_000;
/** The roster sweep cadence (AD-26 said hourly; FB-13 sweeps every 5 minutes). */
const SWEEP_INTERVAL_MS = 5 * 60_000;

/** Thrown inside boot to end the process with a specific code after logging. */
class BootExit extends Error {
  readonly exitCode: ExitCode;
  constructor(exitCode: ExitCode) {
    super(`boot exit ${exitCode}`);
    this.exitCode = exitCode;
  }
}

interface Running {
  paths: HomePaths;
  log: Logger;
  db: Db;
  lock: LockInfo;
  api: FastifyInstance;
  loopback6: Loopback6;
  admin: AdminListener;
  auth: AuthState;
  retentionTimer: NodeJS.Timeout;
  /** FB-62: the upload store; its sweep runs from start and every 10 min. */
  uploads: UploadService;
  retentionInFlight: Promise<unknown> | null;
  sweepTimer: NodeJS.Timeout;
  /** FB-50: removes sessions asleep longer than their project's setting. */
  sleepSweepTimer: NodeJS.Timeout;
  metrics: Metrics;
  /** Upserts the freshness histograms every `FLUSH_INTERVAL_MS`. */
  flushTimer: NodeJS.Timeout;
  /** The bridged plugin's wiring (or the absent stand-in), started after the API binds. */
  agent: BridgeWiring;
  reconciler: Reconciler;
  wake: WakeDetector;
  conversationHub: ConversationHub;
  /** FB-49 runtime: provider plugins (built after the store and the bus, workers start after `core_ready`). */
  runtime: ProviderRuntime;
  pushSender: PushSender;
  usage: UsageService;
  /** FB-49 P12: the watchdog of the other plugins' subagents. */
  pluginWatchdog: SubagentWatchdog;
  /** FB-64: the hub's own update (checks, the offer, the run); stopped with the core. */
  updates: UpdateService;
  /** FB-83: the machines (other hubs) and their open pairings. */
  machines: Machines;
  /** FB-106: the reader of one's own interface folder; its child ends with the core. */
  ownInterface: InterfaceReader | undefined;
}

/** The port a listening Fastify instance is bound to (0 when it listens on a socket). */
function boundPort(server: FastifyInstance): number {
  const address = server.server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

/** Step: state dir with mode 0700, plus `logs/`, `backup/` and `hosts/`. */
function prepareHome(paths: HomePaths): void {
  fileGuard.secureDirSync(paths.home);
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  mkdirSync(paths.backup, { recursive: true, mode: 0o700 });
  fileGuard.secureDirSync(paths.hosts);
}

async function boot(): Promise<Running> {
  process.title = CORE_PROCESS_TITLE;
  process.umask(0o077);

  // Step: environment settings and home.
  let settings: ReturnType<typeof readSettings>;
  try {
    settings = readSettings();
  } catch (error) {
    if (error instanceof SettingsError) {
      createLogger({ dir: null }).error("settings_invalid", { key: error.key });
      throw new BootExit(ExitCode.fatal);
    }
    throw error;
  }
  const paths = homePaths(settings.home);
  try {
    prepareHome(paths);
  } catch (error) {
    createLogger({ dir: null }).error("home_unusable", { code: errorCode(error) });
    throw new BootExit(ExitCode.fatal);
  }

  // Step: logger.
  const log = createLogger({ dir: paths.logs, mirrorToStderr: settings.dev });
  const info = readCoreInfo();

  // Step: single instance, part 1 (lock file). The loser writes nothing to the home.
  const lockState = await checkLock(paths.lock);
  if (lockState.status === "held") {
    log.stderrOnly("warn", "another_core_running", { pid: lockState.lock.pid });
    throw new BootExit(ExitCode.anotherCore);
  }
  // Own start time for the lock, read while the boot goes on; null when it cannot be read.
  const ownStartTimeRead = startTimeOf(process.pid);
  log.info("core_starting", {
    pid: process.pid,
    coreVersion: info.coreVersion,
    staleLock: lockState.status === "stale",
    dev: settings.dev,
  });

  // Step: config (after the lock check, before any port is bound).
  let config: Config;
  let unknownKeys: string[];
  let writtenOptions: Record<string, Record<string, unknown>>;
  try {
    const loaded = loadConfig(paths.config, settings.portOffset);
    config = loaded.config;
    unknownKeys = loaded.unknownKeys;
    writtenOptions = loaded.writtenOptions;
    if (loaded.interfaceDirProblem !== undefined) {
      log.warn("interface_dir_invalid", { reason: loaded.interfaceDirProblem });
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      log.error("config_invalid", { key: error.keyPath });
      throw new BootExit(ExitCode.fatal);
    }
    throw error;
  }
  for (const key of unknownKeys) log.warn("config_unknown_key", { key });

  // Step: the login shell's PATH, before any plugin, poller or session host starts, so that
  // every child inherits it. Not for dev cores (tests) and not when `loginShellPath` is false.
  if (!settings.dev && config.loginShellPath && loginPathApplies()) {
    const startedAt = Date.now();
    const applied = await applyLoginPath(process.env);
    if (applied.ok) {
      log.info("login_path_applied", { added: applied.added, ms: Date.now() - startedAt });
    } else {
      log.warn("login_path_failed", { code: applied.code, ms: Date.now() - startedAt });
    }
  }

  // Step: store (open, refuse newer, back up, migrate).
  let db: Db;
  try {
    db = await openStore({ path: paths.db, backupDir: paths.backup, log });
  } catch (error) {
    if (error instanceof StoreTooNewError) {
      log.error("store_too_new", {
        userVersion: error.userVersion,
        highestMigration: error.highestMigration,
      });
      throw new BootExit(ExitCode.storeTooNew);
    }
    if (error instanceof MigrationError) {
      log.error("migration_failed", {
        version: error.version,
        code: error.sqliteCode ?? "unknown",
      });
      throw new BootExit(ExitCode.fatal);
    }
    log.error("store_open_failed", { code: errorCode(error) });
    throw new BootExit(ExitCode.fatal);
  }

  // Step: roster (stored sessions; memory-only fields start fresh). Roots are read from the
  // store on every signal, so a project removed meanwhile admits nothing.
  const rosterWindowMs = config.rosterWindowHours * HOUR_MS;
  const historyMs = config.historyDays * 24 * HOUR_MS;
  // FB-83 (AD-119): only this computer's folders admit a `cwd`; a machine's are strings.
  const roots = () =>
    listProjects(db).flatMap((row) => {
      const rootPath = localRoot(row);
      return rootPath === null
        ? []
        : [
            {
              projectId: row.id,
              rootPath,
              ignoredFolders: row.ignoredFolders ?? [],
              sleepSweepMs: row.sleepSweepMs ?? null,
            },
          ];
    });
  // FB-94: what the listed packages declare, known before any plugin loads.
  const declared = idHolders(
    declaredProviders(config.providers),
    new Set(defaultProviders().flatMap(({ id }) => (id === null ? [] : [id]))),
  );
  const unprefixed = declared.find(mayBeUnprefixed)?.meta.id ?? null;
  const resumable = declared.flatMap(({ meta }) =>
    meta.resume === true && meta.id !== undefined ? [meta.id] : [],
  );
  const owners = new Owners(db, () => runtime.unprefixedProvider());
  const roster = new Roster({
    roots,
    // A machine applies its own ignored folders before it reports a session.
    settings: () =>
      listProjects(db).map((row) => ({
        projectId: row.id,
        ignoredFolders: localRoot(row) === null ? [] : (row.ignoredFolders ?? []),
        sleepSweepMs: row.sleepSweepMs ?? null,
      })),
    foreignProject: (owner, remoteId) => {
      const row = getForeignProject(db, owner, remoteId);
      return row ? { projectId: row.id, root: ownerPath(row) } : null;
    },
    sweepPaused: (projectId) => owners.sweepPaused(projectId, Date.now()),
    rosterWindowMs,
    historyMs,
    log,
  });
  try {
    // FB-15: a plugin reports its sessions again after a restart; until then they sleep, except
    // those of a `resume` plugin (FB-94).
    sleepProviderSessions(db, Date.now(), resumable);
    const now = Date.now();
    // FB-34: prompt-less ghosts of earlier runs leave the roster before it loads.
    const ghosts = removePromptlessGhosts(db, now, unprefixed);
    if (ghosts > 0) log.info("promptless_sessions_removed", { count: ghosts });
    const stored = loadSessions(db);
    // Every provider's rows load here; a plugin gets its own as `sessions.seed` (P4b-2b).
    roster.load(
      stored.map((record) => ({ record })),
      now,
    );
  } catch (error) {
    log.error("roster_load_failed", { code: errorCode(error) });
    db.close();
    throw new BootExit(ExitCode.fatal);
  }

  // Step: metrics (open waits of the previous run load from the store; the reconcile settles
  // them), then epoch and event bus, so hooks apply (and publish) from the moment the port
  // binds. The bus samples freshness at the first socket write.
  // Set once the runtime below exists; no machine is known before it.
  let awayMachine: (provider: string) => boolean = () => false;
  const metrics = new Metrics({ db, log, away: (provider) => awayMachine(provider) });
  const epoch = `ep_${ulid()}`;
  const bus = new EventBus({ epoch, onSample: metrics.onSample });

  // Live conversation reads (AD-38), created with the API below; admitted hooks nudge it.
  let conversationHub: ConversationHub | null = null;
  // The project history (built below, after `prepare`).
  let projectHistory: ProjectHistory | null = null;
  // FB-49 P14: which provider each watched conversation's `conversation.watch` note went to, and
  // the re-resolution of those (a session may enter the roster after it was first watched).
  let reresolveWatches: () => void = () => {};
  // Shared artifacts (AD-45): admitted `PostToolUse` hooks of the share tool record a share.
  // `/file` locates sessions through the conversation service, created with the API below.
  let locateSession: ConversationService["locate"] | null = null;
  const artifacts = new ArtifactService({
    db,
    bus,
    log,
    roster,
    // FB-83: no file of a machine's project is ever on this disk.
    projectRoot: (projectId) => {
      const row = getProject(db, projectId);
      return row ? localRoot(row) : null;
    },
    locate: (sessionId) => {
      if (locateSession === null) return Promise.reject(new SessionNotFound());
      return locateSession(sessionId);
    },
    maxBytes: config.artifactMaxBytes,
    defaultProvider: () => runtime.unprefixedProvider(),
  });
  // Set once the runtime exists; a machine's count is what that computer reported.
  let farArtifactCount: (sessionId: string) => number | undefined = () => undefined;
  roster.setArtifactCounter(
    (sessionId) => farArtifactCount(sessionId) ?? artifacts.count(sessionId),
  );
  // FB-62 uploads: files kept 12 h under `<home>/uploads`; a live host keeps its folder.
  const uploads = new UploadService({
    db,
    log,
    root: paths.uploads,
    ttlMs: config.uploads.ttlHours * 3_600_000,
    maxTotalBytes: config.uploads.maxTotalBytes,
    // FB-83: a machine's session takes uploads on its own computer: nothing is kept here.
    sessionExists: (sessionId) =>
      db.prepare("SELECT 1 AS x FROM sessions WHERE session_id = ?").get(sessionId) !== undefined &&
      owners.ofSession(sessionId) === null,
    // A hosted session counts as live even before its first poll (the host's own record is the
    // Claude plugin's storage, not read here).
    isLive: (sessionId) => {
      const record = roster.entry(sessionId)?.record;
      return record !== undefined && (record.live === true || record.holder === "host");
    },
  });
  // FB-72: the model and effort each session runs with (host reports, stored effort, switch
  // records). A change re-sends the session; a new record makes open conversations reload.
  const sessionSettings = new SessionSettings({
    db,
    log,
    onChanged: (sessionId) => {
      const session = roster.wireIfInRoster(sessionId, Date.now());
      if (session) bus.publish(EventTypes.sessionUpdated, { session });
    },
    onEvent: (sessionId) => conversationHub?.reload(sessionId),
  });

  // Attention requests (E03 AD-50, P3a): the generic request store. Rows a previous run left open
  // are reloaded before any plugin runs and settled by the reconcile's `attention` step (story
  // 3.4, AD-56); the Claude plugin is their producer and delivers the answers (AD-54). The
  // paired-socket count is read once the auth state exists.
  let pairedSockets: () => number = () => 0;
  let gatewayRef: ProviderGateway | null = null;
  // FB-49 P8: late-bound (needs the runtime and the gateway).
  let usageRef: UsageService | null = null;
  let controlRef: ControlPort | null = null;
  const attentionRequests = new AttentionRequests({
    db,
    bus,
    log,
    roster: { wireIfInRoster: (sessionId, now) => roster.wireIfInRoster(sessionId, now) },
    desk: () => pairedSockets() > 0,
    answers: metrics.answers,
    deviceName: (deviceId) => getDevice(db, deviceId)?.name ?? null,
    // FB-49 P6b: answers reach the plugin's `attention.answer` op; the gateway is built later.
    deliver: gatewayDelivery(() => {
      if (gatewayRef === null) throw new Error("provider gateway not ready");
      return gatewayRef;
    }),
    // FB-83: the content of an on-demand request, asked for one read or answer.
    readDetail: gatewayDetail(() => {
      if (gatewayRef === null) throw new Error("provider gateway not ready");
      return gatewayRef;
    }),
  });
  roster.setAttentionCounter((sessionId) => attentionRequests.count(sessionId));
  // FB-49 P12: requests another plugin left open end `gone` now, before anything is served; the
  // plugin sends them again and they reopen. The in-process producer settles its own at the
  // reconcile.
  try {
    const producer = bridgedAmong(declared.map(({ meta }) => meta.id));
    const ended = endForeignOpenAttention(db, producer, Date.now());
    if (ended > 0) log.info("attention_plugin_rows_ended", { count: ended });
  } catch (error) {
    log.error("attention_store_failed", { id: "-", code: errorCode(error) });
  }
  // What a plugin's session facts commit through: rows, then events (the roster sink's core).
  const commitSink = { db, bus, log, metrics };
  // FB-49 P12: attention, subagents and turns of every plugin that has no producer in process.
  // The watchdog serves only those plugins' sessions; it boots before the plugins start, so the
  // running subagents of sessions that sleep now end `session_gone` before anything is served.
  const pluginTurns: PluginTurns = new PluginTurns({
    answers: metrics.answers,
    roster,
    setTurnEnd: (provider, sessionId, at) => {
      const stamp = stampOf(systemClock);
      commitChanges(
        commitSink,
        { kind: "provider", at: stamp },
        roster.upsert(provider, sessionId, { lastTurnEndAt: at }, stamp),
      );
    },
    drop: (provider, ev, code) => pluginEvents.drop(provider, ev, code),
  });
  const pluginWatchdog: SubagentWatchdog = new SubagentWatchdog({
    db,
    bus,
    log,
    roster,
    config: {
      enabled: config.watchdogEnabled,
      silentMs: config.watchdogSilentMs,
      flagMs: config.watchdogFlagMs,
      longRunningMs: config.watchdogLongRunningMs,
      cpuLifeMs: config.watchdogCpuLifeMs,
      autoAsk: config.watchdogAutoAsk,
      askMs: config.watchdogAskMs,
      askDailyCap: config.watchdogAskDailyCap,
    },
    silence: metrics.silence,
    asks: metrics.asks,
    falseAlarms: metrics.falseAlarms,
    message: (message) =>
      controlRef
        ? controlRef.message({ ...message })
        : Promise.reject(new Error("control port not ready")),
    parent: (sessionId) => pluginTurns.parent(sessionId),
    openAgentWaits: () => {
      const waits = new Set<string>();
      for (const request of attentionRequests.openSummaries()) {
        if (request.agentId) waits.add(subagentKey(request.sessionId, request.agentId));
      }
      return waits;
    },
    owns: (sessionId) => {
      const entry = roster.entry(sessionId);
      return entry !== undefined && !isBridged(entry.record.provider);
    },
    closesOrphans: false,
    steer: (sessionId, base) => pluginSubagents.steer(sessionId, base),
    watches: (t) => pluginSubagents.watches(t),
  });
  const pluginSubagents: PluginSubagents = new PluginSubagents({
    port: pluginWatchdog,
    roster,
    clock: systemClock,
    capabilities: (provider) => runtime.capabilities(provider),
    drop: (provider, ev, code) => pluginEvents.drop(provider, ev, code),
  });
  // FB-83: subagents another watchdog judged; memory only, never clocked.
  const reportedSubagents = new ReportedSubagents({
    bus,
    roster,
    capabilities: (provider) => runtime.capabilities(provider),
    gateway: () => {
      if (gatewayRef === null) throw new Error("provider gateway not ready");
      return gatewayRef;
    },
    drop: (provider, ev, code) => pluginEvents.drop(provider, ev, code),
    // FB-83: another computer is asked through its link, so only while it can be reached.
    canAsk: (provider) => !machineAway(provider),
  });
  const pluginEvents: PluginEvents = new PluginEvents({
    log,
    hasOwnProducer: isBridged,
    capabilities: (provider) => runtime.capabilities(provider),
    roster,
    requests: attentionRequests,
    subagents: pluginSubagents,
    reported: reportedSubagents,
    turns: pluginTurns,
    away: (provider) => machineAway(provider),
  });
  /** FB-83: a machine whose link is not up now; false for a provider of this computer. */
  const machineAway = (provider: string): boolean => {
    const machine = runtime.info().find((item) => item.id === provider)?.machine;
    return machine !== undefined && machine.link !== "online";
  };

  // FB-49 runtime: the provider runtime (AD-99…AD-106), built after the store, the bus and the
  // core's own domains. Claude is a first-party inline plugin like any other connected package
  // (AD-117); the runtime hands it the in-process services it builds its parts from.
  // FB-83: plugins of this computer hear of its projects only; a machine's plugin hears of none.
  const projectInfos = () =>
    listProjects(db).flatMap((row) => {
      const root = localRoot(row);
      return root === null
        ? []
        : [
            {
              projectId: row.id,
              root,
              ignoredFolders: row.ignoredFolders ?? [],
              active: row.active ?? true,
            },
          ];
    });
  // FB-83: late-bound (needs the runtime).
  let machinesRef: Machines | null = null;
  const foreignProjects: ForeignProjectsDeps = {
    db,
    bus,
    log,
    roster,
    attention: attentionRequests,
    metrics,
    rosterWindowMs,
    now: Date.now,
    added: (projectId) => owners.remember(projectId),
  };
  // What the plugins report about their sources, plus the core's own tunnel check.
  const health = new HealthState(bus);
  const bridge = firstPartyBridge(
    {
      config,
      portOffset: settings.portOffset,
      hookRecordDir: settings.hookRecordDir,
      db,
      bus,
      epoch,
      roster,
      roots,
      metrics,
      attentionRequests,
      watchdogAsk: (sessionId, text) =>
        controlRef
          ? controlRef.message({ sessionId, text, origin: "watchdog" })
          : Promise.reject(new Error("control port not ready")),
    },
    sessionSettings,
  );
  const runtime = new ProviderRuntime({
    specifiers: config.providers,
    providerOptions: config.providerOptions,
    inlineServices: bridge.services,
    // FB-49 P9: a dev core (e2e) may shorten the worker restart backoff, e.g. `100,100,100`.
    restartDelaysMs: devRestartDelays(settings.dev, process.env.AGENT_HUB_PROVIDER_RESTART_MS),
    log,
    coreVersion: info.coreVersion,
    dirs: {
      home: paths.home,
      uploads: paths.uploads,
      uploadsTtlHours: uploads.ttlHours,
      dev: settings.dev,
    },
    onHealth: (_provider, data) => health.apply(data),
    onLoad: (_provider, data) => {
      if (data.cpuMs !== undefined) metrics.pollRun(data.cpuMs);
      for (let i = 0; i < (data.events ?? 0); i += 1) metrics.hookEvent();
    },
    projects: projectInfos,
    storage: {
      load: (provider) => loadProviderState(db, provider),
      put: (provider, key, valueJson, at) => putProviderState(db, provider, key, valueJson, at),
      delete: (provider, key) => deleteProviderState(db, provider, key),
    },
    onSession: (change) => {
      const at = stampOf(systemClock);
      const signal: MeasuredSignal =
        change.kind === "batch" && change.origin
          ? {
              kind: "batch",
              at: { ...at, wall: change.origin.at },
              source: change.origin.source,
              settle: change.origin.settle,
              ...(change.origin.sampled === false ? { sampled: false } : {}),
            }
          : change.kind === "batch"
            ? { kind: "batch", at }
            : { kind: "provider", at };
      // P4b-3: a batch item that throws leaves the others applied; its id goes back to the runtime.
      const failed: string[] = [];
      const changes =
        change.kind === "upsert"
          ? roster.upsert(change.provider, change.sessionId, change.data, at, change.apply)
          : change.kind === "ended"
            ? roster.ended(change.provider, change.sessionId, change.data, at, change.apply)
            : roster.applyBatch(change.provider, change.items, at, (sessionId) =>
                failed.push(sessionId),
              );
      commitChanges(commitSink, signal, changes);
      reresolveWatches();
      // The bridged plugin's post-commit observers (prompt ledger, watchdog, attention) run
      // after delivery.
      if (!bridge.sessionsCommitted(change.provider, changes)) {
        pluginEvents.sessionsCommitted(change.provider, changes);
      }
      return failed;
    },
    // FB-83: a machine's projects, then the sessions that waited for them.
    onProjects: (provider, report) => {
      applyProjectsReport(foreignProjects, provider, report);
      const at = stampOf(systemClock);
      const placed = roster.placeWaiting(provider, at);
      commitChanges(commitSink, { kind: "provider", at }, placed);
      reresolveWatches();
      pluginEvents.sessionsCommitted(provider, placed);
    },
    onApplied: bridge.applied,
    onOff: (provider) => {
      bridge.providerOff(provider);
      const at = stampOf(systemClock);
      const changes = roster.providerOff(provider, at);
      commitChanges(commitSink, { kind: "providerOff", at }, changes);
      pluginEvents.providerOff(provider);
      pluginEvents.sessionsCommitted(provider, changes);
      projectHistory?.forgetProvider(provider);
    },
    onResumed: (provider, confirmed) => {
      const at = stampOf(systemClock);
      const changes = roster.providerOff(provider, at, confirmed);
      commitChanges(commitSink, { kind: "providerOff", at }, changes);
      pluginEvents.sessionsCommitted(provider, changes);
    },
    onProviderUpdated: (provider) => {
      bus.publish(EventTypes.providerUpdated, { provider });
      if (provider.machine) machinesRef?.changed();
      pluginEvents.providerUpdated(provider.id, provider.capabilities);
      // FB-49 P14: a provider that is not on has no history to show; what it listed is dropped.
      if (provider.state !== "on") projectHistory?.forgetProvider(provider.id);
      // A provider that is on again has lost its watch notes: send them again.
      if (provider.state === "on") {
        conversationHub?.rewatch((sessionId) => watchProviderOf(sessionId) === provider.id);
        usageRef?.providerOn(provider.id);
      }
    },
    onUsage: (provider, usage) => bus.publish(EventTypes.providerUsage, { provider, usage }),
    onRoadRefused: (provider, via) => machinesRef?.roadRefused(provider, via),
    seed: (provider) =>
      roster.recordsOf(provider).flatMap((record) => {
        const own = runtime.ownSessionId(provider, record.sessionId);
        return own === null ? [] : [storedOwnSession(record, own)];
      }),
    // Settings composition stays the bridge's until a story checks the reference plugin's wire.
    settings: bridge.settings,
    registerView: (provider, view) => {
      roster.provider(provider, view);
    },
    knowsSession: (sessionId) => roster.entry(sessionId) !== undefined,
    // FB-49 P5: events with a session the runtime does not apply itself (core-prefixed ids).
    onEvent: (provider, ev, data) => {
      if (ev === "conversation.changed") {
        conversationHub?.changed(data.sessionId as string, {
          ...(typeof data.agentId === "string" ? { agentId: data.agentId } : {}),
          ...(data.reset === true ? { reset: true } : {}),
        });
      } else if (ev === "commands.changed") {
        bus.publish(EventTypes.sessionCommandsChanged, {
          sessionId: data.sessionId,
          fetchedAt: data.fetchedAt,
        });
      } else if (ev === "artifact.shared") {
        void artifacts
          .onShared({
            sessionId: data.sessionId as string,
            path: data.path as string,
            title: data.title as string,
            note: typeof data.note === "string" ? data.note : null,
            ...(typeof data.key === "string" ? { key: data.key } : {}),
          })
          .catch((error: unknown) =>
            log.error("artifact_share_failed", { code: errorCode(error) }),
          );
      } else {
        // FB-49 P12: attention, subagents and turns of a plugin without a producer in process.
        pluginEvents.onEvent(provider, ev, data);
      }
    },
  });
  awayMachine = machineAway;
  farArtifactCount = (sessionId) => runtime.artifactCountOf(sessionId);
  // FB-83: the machines; each is one instance of the link plugin, started with the workers.
  const coreId = coreIdOf(db);
  const deviceName = new DeviceName(paths.config, config.deviceName);
  const snapshotCore = (): Snapshot["core"] => ({
    ...deviceName.current(),
    version: info.coreVersion,
    os: coreOs(),
    coreId,
    startedAt: lock.startedAt,
    reconciledAt:
      reconciler.reconciledAt === null ? lock.startedAt : toTime(reconciler.reconciledAt),
  });
  /** Every machine of this run, also a removed one: its events may still be replayed. */
  const machineIds = new Set<string>();
  const machines = new Machines({
    dir: paths.machines,
    log,
    runtime: {
      add: (record) => {
        machineIds.add(record.id);
        return runtime.addInstance({
          specifier: REMOTE_PACKAGE,
          instance: record.id,
          label: record.label,
          options: {
            origin: record.origin ?? null,
            deviceId: record.deviceId,
            privateKeyJwk: record.privateKeyJwk,
            coreId: record.coreId,
          },
        });
      },
      remove: async (id) => {
        await runtime.removeInstance(id);
      },
      reconnect: async (id) => {
        await runtime.reconnectInstance(id);
      },
      rename: (id, label) => runtime.setInstanceLabel(id, label),
      roads: (id, origin, roads) => runtime.setInstanceRoads(id, origin, roads),
      takenIds: () => runtime.takenIds(),
      status: (id) => runtime.info().find((item) => item.id === id)?.machine ?? null,
    },
    publish: (list) => bus.publish(EventTypes.machinesChanged, { ...list }),
    // A removed machine takes its projects, with their sessions, along (design 3.2).
    forgetState: (id) => {
      deleteAllProviderState(db, id);
      forgetMachineProjects(foreignProjects, id);
    },
    clientVersion: info.coreVersion,
    epoch,
    ownCoreId: () => coreId,
    ownOrigin: () => remoteOrigin,
    deviceName: () => deviceName.current().deviceName,
    tailscale: () => {
      if (settings.throwaway) return null;
      const bin = findTailscaleBin(process.env.PATH);
      return bin === null ? null : tailscaleExecFor(bin);
    },
  });
  machinesRef = machines;
  // FB-49 P5: the one way the API reaches a plugin's read side (commands, models, conversation).
  const gateway = new ProviderGateway({ runtime, roster });
  gatewayRef = gateway;
  owners.connect({
    providers: () => runtime.info(),
    providerOf: (sessionId) => gateway.providerOf(sessionId),
    providerByPrefix: (sessionId) => gateway.providerByPrefix(sessionId),
    projectOfSession: (sessionId) => roster.entry(sessionId)?.record.projectId ?? null,
  });
  // FB-49 P8: usage limits of providers that declare `usage`: first socket, every 5 min, on command.
  const usageService = new UsageService({
    providers: () =>
      runtime.info().map((info) => ({
        id: info.id,
        usage: info.capabilities.usage === true,
        on: info.state === "on",
      })),
    cached: (provider) => runtime.usage(provider),
    call: (provider) => gateway.call({ provider }, "usage.refresh", {}),
    adopt: (provider, usage) => runtime.setUsage(provider, usage),
    log,
  });
  usageRef = usageService;
  const launchService = new LaunchService({
    gateway,
    providers: () => runtime.info(),
    markersMatch: (projectId, provider) => runtime.markersMatch(projectId, provider),
    rootOf: (projectId) => owners.rootOf(projectId),
    ownerOf: (projectId) => owners.ofProject(projectId),
    trustKnown: (projectId) => folderTrustKnown(db, projectId),
  });
  const readsOptions = {
    gateway,
    connected: (provider: string) => runtime.capabilities(provider) !== null,
    defaultProvider: () => runtime.unprefixedProvider(),
  };
  bus.subscribe((event) => {
    if (
      event.type === EventTypes.projectRegistered ||
      event.type === EventTypes.projectUpdated ||
      event.type === EventTypes.projectRemoved
    ) {
      // FB-83: no plugin hears of a machine's projects; its first report may bring hundreds.
      const { project, projectId } = event.data as {
        project?: { projectId: string };
        projectId?: string;
      };
      if (owners.isForeignProject(project?.projectId ?? projectId ?? "")) return;
      runtime.projectsChanged();
    }
  });
  // FB-49 P12: the sessions of other plugins sleep now, so their running subagents end here.
  try {
    pluginWatchdog.boot();
    pluginSubagents.reconcile();
  } catch (error) {
    log.error("watchdog_boot_failed", { code: errorCode(error) });
  }
  pluginWatchdog.start();
  try {
    await runtime.loadFirstParty();
    await runtime.prepare();
  } catch (error) {
    // A plugin that already took its resource (the hook port) lets it go: held hooks get 204.
    await bridge
      .wiring()
      .closeIngress()
      .catch(() => undefined);
    db.close();
    if (error instanceof RuntimeBootError && error.badOptions !== null) {
      // The plugin refused a setting: named as the core names its own, where the user wrote it.
      const { provider, key } = error.badOptions;
      log.error("config_invalid", { key: optionKeyPath(writtenOptions, provider, key) });
      throw new BootExit(ExitCode.fatal);
    }
    if (error instanceof RuntimeBootError) {
      log.error("provider_boot_failed", { kind: error.kind });
      throw new BootExit(error.kind === "lock_held" ? ExitCode.anotherCore : ExitCode.fatal);
    }
    log.error("provider_boot_failed", { kind: "unknown", code: errorCode(error) });
    throw new BootExit(ExitCode.fatal);
  }
  // The bridged plugin handed its wiring back from `prepare`; without it the hub runs with no
  // agent that can launch or steer (AD-117: connecting is the only switch).
  const agent = bridge.wiring();
  const hookPort = runtime.hookPort();
  const ownStartTime = await ownStartTimeRead;
  const lock: LockInfo = {
    pid: process.pid,
    epoch,
    startedAt: new Date().toISOString(),
    ...(ownStartTime === null ? {} : { startTime: ownStartTime }),
  };
  writeLock(paths.lock, lock);
  // FB-49 P12: one watchdog API over the bridged and the other plugins' subagents.
  const watchdogApi = routedWatchdog({
    primary: agent.watchdog,
    plugins: pluginWatchdog,
    reported: reportedSubagents,
    isPrimary: (sessionId) => isBridged(owners.providerOfSession(sessionId) ?? ""),
  });
  roster.setSubagentCounter((sessionId) => watchdogApi.counts(sessionId));
  /** Releases the hook port on a boot failure after `prepare`. */
  const closeIngress = async (): Promise<void> => {
    await agent.closeIngress();
  };

  // Web Push (E06 story 3, AD-74, AD-75). A new or unreadable key pair, or `pushEnabled: false`,
  // drops every subscription (devices with alerts on subscribe again when next opened). The
  // sender reads ids and opening times of open requests only, never their summaries.
  let vapidPublicKey = "";
  let pushEnabled = config.pushEnabled;
  let vapidKeys: ReturnType<typeof ensureVapid>["keys"] | null = null;
  if (pushEnabled) {
    try {
      const vapid = ensureVapid(paths.vapid);
      vapidKeys = vapid.keys;
      vapidPublicKey = vapid.keys.publicKey;
      if (vapid.created) {
        const dropped = deleteAllPush(db).length;
        log.info("vapid_created", { subscriptionsDropped: dropped });
      }
    } catch (error) {
      log.error("vapid_failed", { code: errorCode(error) });
      pushEnabled = false;
    }
  }
  if (!pushEnabled) {
    try {
      const dropped = deleteAllPush(db).length;
      if (dropped > 0) log.info("push_subscriptions_dropped", { count: dropped });
    } catch (error) {
      log.error("push_drop_failed", { code: errorCode(error) });
    }
  }
  const pushSender = new PushSender({
    openRequests: () => {
      if (!pushEnabled) return [];
      // FB-18: only a boolean per request crosses to the sender, never the project.
      const inactive = new Set(
        listProjects(db)
          .filter((project) => project.active === false)
          .map((project) => project.id),
      );
      return attentionRequests.openSummaries().map((summary) => ({
        id: summary.id,
        openedAt: Date.parse(summary.openedAt),
        quiet: inactive.has(summary.projectId),
        // FB-83: no push for a request whose computer cannot be reached now, until it returns.
        away: !summary.answerable && summary.answerAtCode === MACHINE_OFFLINE,
      }));
    },
    accountAlerts: () => {
      if (!pushEnabled) return [];
      const inactive = new Set(
        listProjects(db)
          .filter((project) => project.active === false)
          .map((project) => project.id),
      );
      return roster
        .rosterSessions(Date.now())
        .filter((session) => isAccountAlert(session.alert))
        .map((session) => ({
          provider: session.provider ?? runtime.unprefixedProvider() ?? "",
          quiet: inactive.has(session.projectId),
        }));
    },
    store: {
      list: () => listPush(db),
      get: (deviceId) => getPush(db, deviceId),
      ok: (deviceId, endpoint, at) => recordPushOk(db, deviceId, endpoint, at),
      failed: (deviceId, endpoint, at) => recordPushFailure(db, deviceId, endpoint, at),
      remove: (deviceId, endpoint) => deletePush(db, deviceId, endpoint),
    },
    send: vapidKeys
      ? webPushSend(vapidKeys, config.pushTtlSec)
      : async () => ({ ok: false, status: null, code: "no_keys" }),
    endpointOk: (endpoint) => endpointProblem(endpoint, config.pushEndpointHosts) === null,
    onRemoved: (deviceId) => {
      const row = getDevice(db, deviceId);
      if (row) bus.publish(EventTypes.deviceUpdated, { device: toWireDevice(row, false) });
    },
    timers: realTimers,
    now: Date.now,
    delayMs: config.pushDelayMs,
    log,
  });

  const reconciler = new Reconciler({
    bus,
    // AD-17: every connected plugin re-reads its own sources inside the core's budget.
    reconcilePlugins: (trigger, budgetMs) => runtime.reconcile(trigger, budgetMs),
    reconcileSubagents: () => {
      agent.watchdog.reconcile();
      pluginSubagents.reconcile();
    },
    reconcileAttention: (trigger, poll) => attentionRequests.reconcile(trigger, poll),
    closeWaits: (trigger, at) =>
      metrics.closeWaits(trigger, at.wall, (sessionId) => {
        return roster.entry(sessionId)?.record.state === "waiting";
      }),
    onBegin: (trigger, at) => metrics.beginReconcile(trigger, at),
    onFinish: (trigger, startedAt, endedAt) => metrics.finishReconcile(trigger, startedAt, endedAt),
    clock: systemClock,
    log,
  });
  const wake = new WakeDetector({
    jumpMs: config.wakeJumpMs,
    tickMs: config.wakeTickMs,
    onWake: () => void reconciler.run("wake"),
    log,
  });
  // FB-65: tunnel check, started after the API binds (below); its verdict rides `health.remote`.
  // FB-99: the origin can change while the core runs (`remote.enable`), so it is read here.
  let remoteOrigin = config.remoteOrigin;
  const remoteMonitor = new RemoteMonitor({
    get remoteOrigin() {
      return remoteOrigin;
    },
    apiPort: () => apiPort,
    pathEnv: process.env.PATH,
    onChange: (remote) => {
      log.info("remote_check", { state: remote.state, reason: remote.reason });
      health.setRemote(remote);
    },
  });
  // FB-64: the hub's own update. Off in a checkout; in a bundle the core holds the schedule and
  // the offer, and a detached `update-run` of the new version does the switch.
  const layout = detectLayout(import.meta.url);
  let launching = 0;
  const hubUse = new HubUse(Date.now);
  // A throwaway hub runs from the real install and must not update or roll it back.
  const bundle = layout.kind === "bundle" && !settings.throwaway ? layout : null;
  const updatePorts = bundle ? bundlePorts({ layout: bundle, stateDir: paths.home }) : null;
  const updates = new UpdateService({
    version: info.coreVersion,
    enabled: bundle !== null && updatePorts !== null,
    config: config.updates,
    saveAutoInstall: (value) => writeAutoInstall(paths.config, value),
    busy: () =>
      busyReason({
        openRequests: () => attentionRequests.openSummaries(),
        launching: () => launching > 0,
        sessions: () => roster.possiblyAtWork(),
        own: (sessionId) => owners.ofSession(sessionId) === null,
        use: hubUse,
        now: Date.now,
      }),
    platform: `${process.platform}-${process.arch}`,
    source: bundle
      ? fetchSource(bundle.installRoot, config.updates.npmRegistry)
      : {
          fetchManifest: () => Promise.reject(new Error("off")),
          fetchBundle: () => Promise.resolve(),
        },
    files: updatePorts?.files ?? { read: () => readUpdateFile(paths.home), setCheckedAt: () => {} },
    bundle: updatePorts?.bundle ?? {
      installedSettings: () => null,
      settingsOf: () => null,
      hasVersion: () => false,
    },
    schema: () => readUserVersion(db),
    held: (automatic) => {
      const open = attentionRequests.openSummaries();
      // FB-108: an update the hub starts by itself does not wait for another computer's request.
      if (open.some((request) => !automatic || owners.ofSession(request.sessionId) === null)) {
        return "approval";
      }
      return launching > 0 ? "launch" : null;
    },
    startRun: updatePorts?.startRun ?? (() => Promise.resolve()),
    runAlive: updatePorts?.runAlive ?? (() => Promise.resolve(false)),
    settingsPlan: updatePorts?.settingsPlan ?? (() => Promise.resolve(null)),
    publish: (status) => bus.publish(EventTypes.updatesChanged, { updates: status }),
    now: Date.now,
    random: Math.random,
    timers: {
      set: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref();
        return handle;
      },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
    log,
  });
  const stopSources = () => {
    updates.stop();
    machines.stop();
    // FB-49 runtime: plugins end with the other sources.
    void runtime.stop().catch(() => undefined);
    remoteMonitor.stop();
    pushSender.stop();
    wake.stop();
    reconciler.stop();
    usageService.stop();
    pluginWatchdog.stop();
    agent.stop();
  };

  // Step: reconcile(start), before the API binds: the first snapshot already reflects it.
  const bootAt = Date.now();
  // The connected plugins reconcile inside the same 5 s budget (AD-17).
  await reconciler.run("start");
  // After the reconcile: requests answered while the core was down are settled by now.
  pushSender.watch(bus);
  pushSender.start(bootAt);

  // Step: auth state (memory only: codes, nonces, tokens, sockets).
  const auth = createAuthState({ db, bus, log });
  pairedSockets = () => auth.sockets.count();
  auth.sockets.onCountChange((count) => usageService.clients(count));

  // Project history: every provider that declares it is asked with `history.list`, on request
  // only (never at start or on a timer).
  const history = new ProjectHistory({
    defaultProvider: runtime.unprefixedProvider(),
    project: (projectId) => {
      const row = getProject(db, projectId);
      return row ? historyProject(row) : null;
    },
    knownCwds: (projectId, provider) => projectSessionCwds(db, projectId, provider),
    session: (sessionId) => roster.entry(sessionId)?.record,
    removedLive: (projectId) => roster.removedLive(projectId),
    historyMs,
    plugins: gatewayHistory({ gateway, runtime }),
    log,
  });

  // Conversations: read on request and while a socket subscribes; never stored (AD-18).
  projectHistory = history;
  const hubSources = {
    db,
    answers: metrics.answers,
    uploads,
    onError: (error: unknown) =>
      log.error("hub_origin_failed", {
        name: error instanceof Error ? error.name : "unknown",
      }),
  };
  const conversation = new ConversationService({
    gateway,
    defaultProvider: () => runtime.unprefixedProvider(),
    session: (sessionId) => roster.entry(sessionId)?.record,
    project: (projectId) => {
      const row = getProject(db, projectId);
      return row ? historyProject(row) : null;
    },
    projects: () => listProjects(db).map(historyProject),
    history,
    settingItems: (sessionId) => sessionSettings.settingItems(sessionId),
    hasConversation: (provider) => runtime.capabilities(provider)?.conversation !== undefined,
    hubRecords: (sessionId) => hubRecords(hubSources, sessionId),
    log,
  });
  /** Whose conversation a session is: the roster's provider, else the id's prefix, else the default. */
  const watchProviderOf = (sessionId: string): string => owners.providerOfSession(sessionId) ?? "";
  const noteWatch = (provider: string, sessionId: string, on: boolean): void => {
    const own = runtime.ownSessionId(provider, sessionId);
    if (own !== null) runtime.note(provider, "conversation.watch", { sessionId: own, on });
  };
  const watchRouter = new WatchRouter({ resolve: watchProviderOf, note: noteWatch });
  const hub = new ConversationHub({
    service: conversation,
    // The provider nudges (`conversation.changed`) only while someone watches the session.
    watchNote: (sessionId, on) => watchRouter.watch(sessionId, on),
    projectRegistered: (projectId) => getProject(db, projectId) !== null,
    debounceMs: config.conversationReadDebounceMs,
    safetyPollMs: config.conversationSafetyPollMs,
    log,
  });
  conversationHub = hub;
  reresolveWatches = () => watchRouter.reresolve();
  locateSession = (sessionId) => conversation.locate(sessionId);

  // Step: interface API (built, not yet bound), then the admin socket, then the API port: a
  // caller that sees `/api/meta` answer can always reach `admin.sock`. Until the API binds, the
  // admin `apiPort` getter returns the configured port (equal to the bound one unless it is 0).
  const meta: Meta = {
    apiVersion: 1,
    minClientVersion: info.minClientVersion,
    coreVersion: info.coreVersion,
    epoch,
    remoteOrigin,
    features: [
      CORE_LINK_FEATURE,
      CORE_CONTROL_FEATURE,
      CORE_PROJECTS_FEATURE,
      CORE_BYTES_FEATURE,
      CORE_GATEWAY_FEATURE,
    ],
    os: coreOs(),
  };
  const remoteAccess = new RemoteAccessService({
    origin: () => remoteOrigin,
    setOrigin: (origin) => {
      remoteOrigin = origin;
      meta.remoteOrigin = origin;
      void remoteMonitor.tick();
    },
    apiPort: () => apiPort,
    configPath: paths.config,
    taken: takenPortStore(db),
    log,
    ...(settings.throwaway ? { cli: () => null } : {}),
  });
  // One control port for the API's steer commands and the watchdog's status ask (FB-49 P6b).
  const plainControl = gatewayControl({
    gateway,
    uploads,
    launch: launchService,
    rootOf: (projectId) => owners.rootOf(projectId),
    machineOf: {
      project: (projectId) => owners.ofProject(projectId),
      session: (sessionId) => owners.ofSession(sessionId),
    },
    ledger: (provider) => pluginTurns.ledgerFor(provider),
    traits: {
      of: (provider) => runtime.traits(provider),
      coreSessionId: (provider, own) => runtime.coreSessionId(provider, own),
    },
    effort: sessionSettings,
    log,
    shown: (sessionId) => roster.wireSession(sessionId) !== null,
    defaultProvider: () => runtime.unprefixedProvider(),
    locate: (sessionId) => conversation.locateListed(sessionId),
    // The provider looks itself (and says why not) when the hub finds no place.
    placeOf: (sessionId) =>
      conversation.locate(sessionId).then(
        (located) => conversation.placeOf(located),
        () => ({}),
      ),
    trust: {
      known: (projectId) => folderTrustKnown(db, projectId),
      markTrusted: (projectId) => markFolderTrusted(db, projectId, Date.now()),
    },
  });
  // A launch or a continue in progress holds an update back (FB-64).
  const counted = async <T>(run: () => Promise<T>): Promise<T> => {
    launching += 1;
    try {
      return await run();
    } finally {
      launching -= 1;
    }
  };
  const control: ControlPort = {
    ...plainControl,
    launch: (input) => counted(() => plainControl.launch(input)),
    continue: (input) => counted(() => plainControl.continue(input)),
  };
  controlRef = control;
  // FB-83 (AD-125): sessions and providers of another machine stay off a `core` device.
  const foreign = foreignFrom({
    providers: () => runtime.info(),
    machineIds,
    providerOfSession: (sessionId) =>
      gateway.providerOf(sessionId) ?? gateway.providerByPrefix(sessionId),
    // A stored session of a machine's project stays that machine's also while its link is not up.
    ownedSession: (sessionId) => owners.ofSession(sessionId) !== null,
    project: (projectId) => owners.isForeignProject(projectId),
  });
  // FB-106: the folder of one's own interface. Judged now for the log only, without waiting for
  // it (its disk may hang), and again on each request.
  const ownInterface =
    config.interfaceDir === null
      ? undefined
      : new InterfaceReader(config.interfaceDir, {
          homeDir: homedir(),
          stateDir: paths.home,
          ...installGuardsOf(detectLayout(import.meta.url)),
        });
  void ownInterface?.ask({ op: "check" }).then(({ problem }) => {
    if (problem !== undefined) log.warn("interface_folder_unusable", { reason: problem });
  });
  let apiPort = config.apiPort;
  // The API on `[::1]`, taken once the port is known.
  let loopback6: Loopback6 = { state: "unavailable", close: () => {} };
  let api: FastifyInstance;
  try {
    api = await buildApi({
      meta: () => meta,
      log,
      db,
      bus,
      auth,
      foreign,
      // FB-83 R5: whose a command is, and what that computer knows of it.
      machineCommands: {
        of: ({ sessionId, projectId }) =>
          typeof sessionId === "string"
            ? owners.ofSession(sessionId)
            : typeof projectId === "string"
              ? owners.ofProject(projectId)
              : null,
        // A computer removed here can never be asked: it is not waited for.
        outcome: async (machine, commandId, startedAt) =>
          machines.gone(machine, startedAt)
            ? { state: "unknown" }
            : gateway.call({ provider: machine }, "command.outcome", { commandId }),
      },
      // FB-83: the seen mark of a machine's session is passed on to it.
      seen: (sessionId, turnEndAt) => {
        const owner = owners.ofSession(sessionId);
        const own = owner === null ? null : runtime.ownSessionId(owner, sessionId);
        if (owner !== null && own !== null) {
          runtime.note(owner, "session.seen", { sessionId: own, turnEndAt: toTime(turnEndAt) });
        }
      },
      apiPort: () => apiPort,
      allowedHosts: config.allowedHosts,
      trustForwardedHost: config.trustForwardedHost,
      ...(ownInterface ? { ownInterface } : {}),
      projects: { homeDir: homedir(), rosterWindowMs },
      // Set by `reconcile(start)` above, before this API binds; later wake reconciles move it.
      snapshotCore,
      health: () => health.current(),
      roster,
      history,
      historyName: () =>
        runtime.info().find((item) => item.id === runtime.unprefixedProvider())?.name ?? null,
      conversation,
      conversationHub: hub,
      metrics,
      steer: {
        settings: sessionSettings,
        control,
      },
      attention: attentionRequests,
      watchdog: watchdogApi,
      commands: gatewayCommandsPort(readsOptions),
      models: gatewayModelsPort(readsOptions),
      artifacts,
      uploads,
      machineFiles: new MachineFiles({
        gateway,
        ownerOfSession: (sessionId) => owners.ofSession(sessionId),
        ownerOfProject: (projectId) => owners.ofProject(projectId),
        projectOfSession: (sessionId) => roster.entry(sessionId)?.record.projectId ?? null,
        maxBytes: config.artifactMaxBytes,
        log,
      }),
      // FB-49 runtime: `Snapshot.providers`.
      providers: () => runtime.info(),
      launch: launchService,
      usage: usageService,
      updates,
      use: hubUse,
      remote: remoteAccess,
      machines,
      deviceName,
      gateway: {
        ownCoreId: coreId,
        links: () => machines.links(),
        onUnlinked: (listener) => machines.onUnlinked(listener),
      },
      machineProjects: new MachineProjects({
        machines,
        call: (provider, op, args) => gateway.call({ provider }, op, args),
        choose: (owner, remoteId, look) =>
          chooseForeignLook(foreignProjects, owner, remoteId, look),
      }),
      sessionContext: (sessionId) =>
        gateway.call({ sessionId }, "session.contextDetail", { sessionId }),
      push: {
        enabled: pushEnabled,
        vapidPublicKey,
        endpointHosts: config.pushEndpointHosts,
        sender: pushSender,
      },
    });
  } catch (error) {
    log.error("api_bind_failed", { port: config.apiPort, code: errorCode(error) });
    stopSources();
    await closeIngress();
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  const loseAnswers = settings.throwaway ? installLoseAnswers(api.server) : undefined;
  const admin = buildAdmin({
    meta: () => meta,
    log,
    db,
    auth,
    apiPort: () => apiPort,
    hookPort: () => hookPort,
    apiIpv6: () => loopback6.state,
    pid: process.pid,
    startedAt: lock.startedAt,
    dev: settings.dev,
    push: { enabled: pushEnabled, now: Date.now },
    remote: () => remoteMonitor.current,
    // FB-49 runtime: `GET /admin/v1/providers`.
    providers: () => ({ providers: runtime.adminInfo() }),
    machines: () => machines.list().items,
    roadless: (id) => machines.roadless(id),
    onClockJump: (ms) => wake.injectJump(ms),
    ...(loseAnswers ? { loseAnswers } : {}),
    // Doctor's drift checks: what the unprefixed plugin has seen, and the names of the
    // projects, which only the core knows.
    census: async () => {
      const provider = runtime.unprefixedProvider();
      if (provider === null) throw new Error("no provider to ask");
      const census = await runtime.call(provider, "census", {});
      const projectNames = listProjects(db)
        .map((row) => row.name)
        .filter((name) => name.length > 0 && name.length <= 64)
        .slice(0, 200);
      return { ...census, projectNames } as AdminCensus;
    },
    shutdown: {
      ready: () => requestStop !== null,
      run: () => requestStop?.("admin"),
    },
  });
  let adminListener: AdminListener;
  try {
    adminListener = await listenAdmin(admin, paths.adminSock, {
      onRefused: (reason) => log.warn("admin_pipe_refused", { reason }),
    });
    // Logged before the API binds: the boot order the boot test pins (admin first).
    log.info("admin_listening");
  } catch (error) {
    log.error("admin_bind_failed", { code: errorCode(error) });
    stopSources();
    await admin.close();
    ipc.cleanup(paths.adminSock);
    await api.close();
    await closeIngress();
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  try {
    await api.listen({ port: config.apiPort, host: "127.0.0.1" });
    apiPort = boundPort(api);
  } catch (error) {
    log.error("api_bind_failed", { port: config.apiPort, code: errorCode(error) });
    stopSources();
    await api.close();
    await adminListener.close();
    adminListener.removeFile();
    await closeIngress();
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  loopback6 = await listenLoopback6(api.server, apiPort);
  if (loopback6.state === "taken") {
    // `localhost` may then lead to that program.
    log.warn("api_ipv6_taken", { port: apiPort });
  } else if (loopback6.state === "unavailable") {
    log.info("api_ipv6_unavailable", { port: apiPort, code: loopback6.code });
  }
  if (!settings.throwaway) remoteMonitor.start();
  // A throwaway hub does not outlive the command that started it, however that one ended.
  else process.stdin.on("end", () => process.kill(process.pid, "SIGTERM")).resume();
  updates.start();

  // Step: schedulers (retention, roster sweep, metrics flush and load sampler, Swttch registry,
  // agents poll, process probe, wake tick). The poll continues at its cadence from the
  // reconcile's poll.
  const running: Running = {
    paths,
    log,
    db,
    lock,
    api,
    loopback6,
    admin: adminListener,
    auth,
    uploads,
    retentionInFlight: null,
    retentionTimer: setInterval(() => scheduleRetention(running, config), RETENTION_INTERVAL_MS),
    sweepTimer: setInterval(() => {
      try {
        const at = stampOf(systemClock);
        commitChanges(commitSink, { kind: "sweep", at }, roster.sweep(at));
      } catch (error) {
        log.error("roster_sweep_failed", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }, SWEEP_INTERVAL_MS),
    sleepSweepTimer: setInterval(() => {
      try {
        runSleepSweep(
          { roster, db, bus, log, openRequests: (sessionId) => attentionRequests.count(sessionId) },
          Date.now(),
        );
      } catch (error) {
        log.error("sleep_sweep_failed", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }, SLEEP_SWEEP_INTERVAL_MS),
    metrics,
    flushTimer: setInterval(() => metrics.flush(), FLUSH_INTERVAL_MS),
    agent,
    reconciler,
    wake,
    conversationHub: hub,
    runtime,
    pushSender,
    usage: usageService,
    pluginWatchdog,
    updates,
    machines,
    ownInterface,
  };
  running.retentionTimer.unref();
  running.sweepTimer.unref();
  running.sleepSweepTimer.unref();
  running.flushTimer.unref();
  metrics.startSampler({
    liveSessions: () => roster.liveCount(),
    wsClients: () => auth.sockets.count(),
  });
  scheduleRetention(running, config);
  uploads.start();
  // The Claude plugin's schedulers start with the `start` op (`runtime.startInline()` below).
  wake.start();

  log.info("core_ready", { epoch, apiPort, hookPort, pid: process.pid });
  // FB-49 runtime: first-party plugins start after the API binds; workers start after
  // `core_ready`, so a plugin never delays the core.
  await runtime.startInline();
  machines.load();
  runtime.startWorkers();
  return running;
}

function scheduleRetention(running: Running, config: Config): void {
  if (running.retentionInFlight) return;
  running.retentionInFlight = runRetention({
    db: running.db,
    backupDir: running.paths.backup,
    logsDir: running.paths.logs,
    historyDays: config.historyDays,
    now: Date.now,
    log: running.log,
  })
    .catch((error: unknown) => running.log.error("retention_failed", { code: errorCode(error) }))
    .finally(() => {
      running.retentionInFlight = null;
    });
}

/**
 * SIGTERM/SIGINT: close event sockets and listeners (unlinking `admin.sock`), record the
 * clean stop, release the lock, exit 0.
 */
async function shutdown(running: Running, signal: string): Promise<never> {
  const { log } = running;
  log.info("core_stopping", { signal });
  clearInterval(running.retentionTimer);
  running.uploads.stop();
  clearInterval(running.sweepTimer);
  clearInterval(running.sleepSweepTimer);
  clearInterval(running.flushTimer);
  running.metrics.stopSampler();
  running.wake.stop();
  running.reconciler.stop();
  // Stops scheduling and kills an in-flight `agents --json` child; no signal applies after.
  running.conversationHub.stop();
  // FB-49 runtime: events stop applying now; the plugins end after the listeners close.
  stopFolderRunner();
  running.runtime.mute();
  running.usage.stop();
  running.pluginWatchdog.stop();
  running.pushSender.stop();
  running.updates.stop();
  running.machines.stop();
  running.ownInterface?.stop();
  // Stops the poller, probe, registry and watchdog, closes the host links (hosts keep running,
  // AD-39) and gives every held hook 204 before any listener closes (AD-52).
  running.agent.stop();
  let exitCode: ExitCode = ExitCode.ok;
  try {
    running.auth.sockets.closeAll(1001, "core stopping");
    running.auth.relays.closeAll(1001, "core stopping");
    running.loopback6.close();
    await Promise.all([running.admin.close(), running.api.close(), running.agent.closeIngress()]);
    running.admin.removeFile();
    await running.runtime.stop();
    await running.retentionInFlight;
    // Freshness of the last minutes (store errors are logged inside, never thrown).
    running.metrics.flush();
    setMeta(running.db, "last_clean_shutdown_at", String(Date.now()));
    running.db.close();
  } catch (error) {
    log.error("shutdown_failed", { code: errorCode(error) });
    exitCode = ExitCode.fatal;
  }
  removeLock(running.paths.lock, running.lock);
  log.info("core_stopped", { exitCode });
  process.exit(exitCode);
}

/** Set once boot finished: the one `stopping`-guarded stop that a signal or the admin route runs. */
let requestStop: ((signal: string) => void) | null = null;

async function main(): Promise<void> {
  // FB-64: the updater's probe of a database copy; nothing else of the core starts.
  if (process.argv[2] === "--check-store") {
    const result = await checkStore(process.argv[3]);
    process.stdout.write(`${result.line}\n`);
    process.exit(result.code);
  }
  let running: Running;
  try {
    running = await boot();
  } catch (error) {
    if (error instanceof BootExit) process.exit(error.exitCode);
    createLogger({ dir: null }).error("boot_failed", { code: errorCode(error) });
    process.exit(ExitCode.fatal);
  }
  let stopping = false;
  const onSignal = (signal: string) => {
    if (stopping) return;
    stopping = true;
    void shutdown(running, signal);
  };
  requestStop = onSignal;
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("uncaughtException", (error) => {
    running.log.error("uncaught_exception", { code: errorCode(error), name: error.name });
    running.admin.removeFile();
    removeLock(running.paths.lock, running.lock);
    process.exit(ExitCode.fatal);
  });
}

await main();

/** FB-49 P9: `AGENT_HUB_PROVIDER_RESTART_MS=100,100,100`, honoured only with `AGENT_HUB_DEV=1`. */
function devRestartDelays(dev: boolean, raw: string | undefined): number[] | undefined {
  if (!dev || raw === undefined || !/^\d+(,\d+)*$/.test(raw)) return undefined;
  return raw.split(",").map(Number);
}
