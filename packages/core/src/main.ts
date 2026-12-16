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
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { EventTypes, type Meta, toTime } from "@agent-hub/contract";
import { HOST_PROTOCOL_VERSION } from "@agent-hub/contract/host";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";
import { buildAdmin } from "./api/admin.ts";
import { type AuthState, createAuthState } from "./api/auth/state.ts";
import { buildCensus } from "./api/census.ts";
import { endpointProblem } from "./api/push/endpoint.ts";
import { PushSender, realTimers, webPushSend } from "./api/push/sender.ts";
import { ensureVapid } from "./api/push/vapid.ts";
import { buildApi } from "./api/server.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { CLAUDE_PACKAGE } from "./config-defaults.ts";
import { readCoreInfo } from "./core-info.ts";
import { ArtifactService } from "./domain/artifacts.ts";
import { AttentionRequests } from "./domain/attention/requests.ts";
import { stampOf, systemClock } from "./domain/clock.ts";
import { ConversationService, SessionNotFound } from "./domain/conversation.ts";
import { ConversationHub, defaultTranscriptRoot } from "./domain/conversation-hub.ts";
import { ProjectHistory } from "./domain/history.ts";
import { FLUSH_INTERVAL_MS, Metrics } from "./domain/metrics/index.ts";
import { Roster } from "./domain/roster.ts";
import { commitChanges } from "./domain/roster-sink.ts";
import { SessionSettings } from "./domain/session-settings.ts";
import { runSleepSweep, SLEEP_SWEEP_INTERVAL_MS } from "./domain/sleep-sweep.ts";
import { UploadService } from "./domain/uploads.ts";
import { EventBus } from "./events/bus.ts";
import { ExitCode } from "./exit-codes.ts";
import { CORE_PROCESS_TITLE, checkLock, type LockInfo, removeLock, writeLock } from "./lock.ts";
import { createLogger, type Logger } from "./log.ts";
import { AgentsPoller, runAgentsJson } from "./providers/claude/agents-poller/poller.ts";
import { AttentionDomain } from "./providers/claude/attention/domain.ts";
import {
  createSdkListing,
  ListingSessions,
  withoutListingRows,
} from "./providers/claude/commands/listing.ts";
import { ProjectModelsService } from "./providers/claude/commands/models.ts";
import { SessionCommandsService } from "./providers/claude/commands/service.ts";
import { ApprovalResponder } from "./providers/claude/control/approval-responder.ts";
import { Launcher } from "./providers/claude/control/launcher.ts";
import { MessageSender } from "./providers/claude/control/message-sender.ts";
import { TakeOver } from "./providers/claude/control/take-over.ts";
import { HookCensus } from "./providers/claude/hook-ingress/census.ts";
import { HeldHooks } from "./providers/claude/hook-ingress/held.ts";
import { boundPort, startHookIngress } from "./providers/claude/hook-ingress/ingress.ts";
import { createHookRecorder, type HookRecorder } from "./providers/claude/hook-ingress/record.ts";
import { ensureHookToken } from "./providers/claude/hook-ingress/token.ts";
import { HostLinks } from "./providers/claude/host-link/link.ts";
import { ensureHostToken } from "./providers/claude/host-link/token.ts";
import { HostWatcher } from "./providers/claude/host-link/watch.ts";
import { type ClaudeProvider, claudeProvider } from "./providers/claude/index.ts";
import { claudeInfo } from "./providers/claude/info.ts";
import { isAlive, ProcessProbe } from "./providers/claude/process-probe.ts";
import { type Change, ClaudeSessions } from "./providers/claude/sessions.ts";
import type { HookSignal, HostSignal, Signal } from "./providers/claude/signals.ts";
import { applyAndCommit, commitApplied, type RosterSink } from "./providers/claude/sink.ts";
import { type HolderPin, SwttchRegistry } from "./providers/claude/swttch/registry.ts";
import {
  createSdkConversationReader,
  createSdkTranscriptReader,
  createSubagentFiles,
  sessionKeys,
  UnrecognizedCensus,
} from "./providers/claude/transcript/index.ts";
import { readLatestEffort, readLatestModel } from "./providers/claude/transcript/model.ts";
import { locateTranscript } from "./providers/claude/transcript/stitch.ts";
import { TitleRefresher } from "./providers/claude/transcript/titles.ts";
import { subagentKey, WatchdogDomain } from "./providers/claude/watchdog/domain.ts";
import { ProviderRuntime, RuntimeBootError } from "./providers/runtime/runtime.ts";
import { Reconciler } from "./reconcile.ts";
import { RemoteMonitor } from "./remote-check.ts";
import { type HomePaths, homePaths, readSettings, SettingsError } from "./settings.ts";
import { type Db, getMeta, openStore, StoreTooNewError, setMeta } from "./store/db.ts";
import { getDevice, toWireDevice } from "./store/devices.ts";
import { endHost, openHosts } from "./store/hosts.ts";
import { MigrationError } from "./store/migrate.ts";
import { getProject, listProjects } from "./store/projects.ts";
import {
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
  hookIngress: FastifyInstance;
  api: FastifyInstance;
  admin: FastifyInstance;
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
  /** Claude's parts, started after the API binds and stopped first on shutdown. */
  claudeAgent: ClaudeProvider;
  reconciler: Reconciler;
  wake: WakeDetector;
  conversationHub: ConversationHub;
  /** FB-49 runtime: provider plugins (built after the store and the bus, workers start after `core_ready`). */
  runtime: ProviderRuntime;
  pushSender: PushSender;
}

/** The persisted `swttch_holder_pin` meta value, or null when absent or malformed. */
function readHolderPin(raw: string | null | undefined): HolderPin | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { version?: unknown; actions?: unknown };
    if (
      (value.version === null || typeof value.version === "string") &&
      Array.isArray(value.actions) &&
      value.actions.every((action) => typeof action === "string")
    ) {
      return { version: value.version as string | null, actions: value.actions as string[] };
    }
  } catch {
    // malformed: treated as no pin
  }
  return null;
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

/** Step: state dir with mode 0700, plus `logs/`, `backup/` and `hosts/`. */
function prepareHome(paths: HomePaths): void {
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  chmodSync(paths.home, 0o700);
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  mkdirSync(paths.backup, { recursive: true, mode: 0o700 });
  mkdirSync(paths.hosts, { recursive: true, mode: 0o700 });
  chmodSync(paths.hosts, 0o700);
}

/**
 * Step: admin socket. The lock check and the exclusive hook port already passed, so a file
 * left at the path is stale: unlink it, listen, then restrict the socket to the user.
 */
/** Removes `path` only when it is a socket; never throws (cleanup paths). */
function removeSocketFile(path: string): void {
  try {
    if (lstatSync(path).isSocket()) rmSync(path);
  } catch {
    // Gone already, or not ours to remove.
  }
}

async function listenAdmin(admin: FastifyInstance, path: string): Promise<void> {
  try {
    if (lstatSync(path).isSocket()) rmSync(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await admin.listen({ path });
  chmodSync(path, 0o600);
}

/** Step: `hook.url`, written atomically on every start (the shim reads it per hook). */
function writeHookUrl(paths: HomePaths, hookPort: number): void {
  const tmp = `${paths.hookUrl}.${process.pid}.tmp`;
  writeFileSync(tmp, `http://127.0.0.1:${hookPort}/hook/v1\n`, { mode: 0o600 });
  renameSync(tmp, paths.hookUrl);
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
  const lockState = checkLock(paths.lock);
  if (lockState.status === "held") {
    log.stderrOnly("warn", "another_core_running", { pid: lockState.lock.pid });
    throw new BootExit(ExitCode.anotherCore);
  }
  log.info("core_starting", {
    pid: process.pid,
    coreVersion: info.coreVersion,
    staleLock: lockState.status === "stale",
    dev: settings.dev,
  });

  // Step: config (after the lock check, before any port is bound).
  let config: Config;
  let unknownKeys: string[];
  try {
    const loaded = loadConfig(paths.config, settings.portOffset);
    config = loaded.config;
    unknownKeys = loaded.unknownKeys;
  } catch (error) {
    if (error instanceof ConfigError) {
      log.error("config_invalid", { key: error.keyPath });
      throw new BootExit(ExitCode.fatal);
    }
    throw error;
  }
  for (const key of unknownKeys) log.warn("config_unknown_key", { key });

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
  const roots = () =>
    listProjects(db).map((row) => ({
      projectId: row.id,
      rootPath: row.rootPath,
      ignoredFolders: row.ignoredFolders ?? [],
      sleepSweepMs: row.sleepSweepMs ?? null,
    }));
  const roster = new Roster({ roots, rosterWindowMs, historyMs, log });
  const claude = new ClaudeSessions({
    roster,
    isAlive,
    hookGraceMs: config.hookGraceMs,
    endTombstoneMs: config.endTombstoneMs,
    log,
    // The attention domain is created later (AD-55 row P5′).
    hasOpenQuestion: (sessionId) => attentionRef?.hasOpenQuestion(sessionId) ?? false,
  });
  try {
    // Open `hosts` rows keep their sessions held by a (not yet linked) host (E02 story 3).
    // FB-15: a plugin reports its sessions again after a restart; until then they sleep.
    sleepProviderSessions(db, Date.now());
    const now = Date.now();
    // FB-34: prompt-less ghosts of earlier runs leave the roster before it loads.
    const ghosts = removePromptlessGhosts(db, now);
    if (ghosts > 0) log.info("promptless_sessions_removed", { count: ghosts });
    const stored = loadSessions(db);
    claude.load(
      stored.filter((record) => record.provider === CLAUDE_PROVIDER),
      now,
      openHosts(db),
    );
    roster.load(
      stored.filter((record) => record.provider !== CLAUDE_PROVIDER).map((record) => ({ record })),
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
  const metrics = new Metrics({ db, log });
  const epoch = `ep_${ulid()}`;
  const bus = new EventBus({ epoch, onSample: metrics.onSample });

  // Step: hook token (created 0600 when missing or malformed; the installer reuses it).
  let hookToken: string;
  try {
    hookToken = ensureHookToken(paths.hookToken);
  } catch (error) {
    log.error("hook_token_failed", { code: errorCode(error) });
    db.close();
    throw new BootExit(ExitCode.fatal);
  }
  let recorder: HookRecorder | null = null;
  if (settings.hookRecordDir !== null) {
    recorder = createHookRecorder(settings.hookRecordDir, log);
    log.info("hook_record_mode", { on: true });
  }

  // The roster sink: hooks, polls and probes apply through it. The poller is created after the
  // hook ingress; until it starts, a "poll soon" has nothing to bring forward.
  let poller: AgentsPoller | null = null;
  // Live conversation reads (AD-38), created with the API below; admitted hooks nudge it.
  let conversationHub: ConversationHub | null = null;
  // Shared artifacts (AD-45): admitted `PostToolUse` hooks of the share tool record a share.
  // `/file` locates sessions through the conversation service, created with the API below.
  let locateSession: ConversationService["locate"] | null = null;
  const artifacts = new ArtifactService({
    db,
    bus,
    log,
    roster,
    projectRoot: (projectId) => getProject(db, projectId)?.rootPath ?? null,
    locate: (sessionId) => {
      if (locateSession === null) return Promise.reject(new SessionNotFound());
      return locateSession(sessionId);
    },
    maxBytes: config.artifactMaxBytes,
  });
  roster.setArtifactCounter((sessionId) => artifacts.count(sessionId));
  // FB-62 uploads: files kept 12 h under `<home>/uploads`; a live host keeps its folder.
  const uploads = new UploadService({
    db,
    log,
    root: paths.uploads,
    ttlMs: config.uploads.ttlHours * 3_600_000,
    maxTotalBytes: config.uploads.maxTotalBytes,
    sessionExists: (sessionId) =>
      db.prepare("SELECT 1 AS x FROM sessions WHERE session_id = ?").get(sessionId) !== undefined,
    isLive: (sessionId) =>
      openHosts(db).some((host) => host.sessionId === sessionId) ||
      roster.entry(sessionId)?.record.live === true,
  });
  // Subagents (E04 AD-61): tracked from `SubagentStart`; the sink hands it every signal after the
  // roster applied it. Stored rows load before the first hook; `reconcile(start)` settles them.
  // The attention domain is created later: a late-bound read of its open requests that carry an
  // `agentId` pauses that subagent's silence clock (AD-64).
  let attentionRef: AttentionDomain | null = null;
  let messageSender: MessageSender | null = null;
  const watchdog = new WatchdogDomain({
    db,
    bus,
    log,
    roster,
    files: createSubagentFiles(),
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
    // Late-bound: the sender needs the host links and the plugin registry, created below.
    send: (sessionId, text) =>
      messageSender
        ? messageSender.send({ sessionId, text, origin: "watchdog" })
        : Promise.reject(new Error("message sender not ready")),
    cliPid: (sessionId) => claude.cliPid(sessionId),
    openAgentWaits: () => {
      const waits = new Set<string>();
      for (const request of attentionRef?.openSummaries() ?? []) {
        if (request.agentId) waits.add(subagentKey(request.sessionId, request.agentId));
      }
      return waits;
    },
  });
  roster.setSubagentCounter((sessionId) => watchdog.counts(sessionId));
  try {
    watchdog.boot();
  } catch (error) {
    log.error("watchdog_boot_failed", { code: errorCode(error) });
  }
  // Hook field census: fed by the sink, read by doctor's census route.
  const hookCensus = new HookCensus(db, log);
  const sink: RosterSink = {
    roster: claude,
    db,
    bus,
    log,
    census: hookCensus,
    onPollSoon: () => poller?.requestSoon(),
    metrics,
    watchdog,
    // Late-bound: the attention domain exists once the ingress is up (it needs `held`).
    afterApply: (signal, changes) => {
      attentionRef?.signal(signal);
      wantTitles(signal, changes);
    },
  };
  // FB-49 runtime: the provider runtime (AD-99…AD-106) replaces the FB-15 plugin host. It is built
  // here, after the store and the bus; Claude stays hand-wired and is listed as a built-in entry.
  const projectInfos = () =>
    listProjects(db).map((row) => ({
      projectId: row.id,
      root: row.rootPath,
      ignoredFolders: row.ignoredFolders ?? [],
      active: row.active ?? true,
    }));
  const runtime = new ProviderRuntime({
    specifiers: config.providers,
    providerOptions: config.providerOptions,
    builtins: { [CLAUDE_PACKAGE]: claudeInfo(info.coreVersion) },
    // FB-49 P9: a dev core (e2e) may shorten the worker restart backoff, e.g. `100,100,100`.
    restartDelaysMs: devRestartDelays(settings.dev, process.env.AGENT_HUB_PROVIDER_RESTART_MS),
    log,
    coreVersion: info.coreVersion,
    projects: projectInfos,
    storage: {
      load: (provider) => loadProviderState(db, provider),
      put: (provider, key, valueJson, at) => putProviderState(db, provider, key, valueJson, at),
      delete: (provider, key) => deleteProviderState(db, provider, key),
    },
    onSession: (change) => {
      const at = stampOf(systemClock);
      commitChanges(
        sink,
        { kind: "provider", at },
        change.kind === "upsert"
          ? roster.upsert(change.provider, change.sessionId, change.data, at, change.apply)
          : roster.ended(change.provider, change.sessionId, change.data, at, change.apply),
      );
    },
    onOff: (provider) => {
      const at = stampOf(systemClock);
      commitChanges(sink, { kind: "providerOff", at }, roster.providerOff(provider, at));
    },
    onProviderUpdated: (provider) => bus.publish(EventTypes.providerUpdated, { provider }),
    onUsage: (provider, usage) => bus.publish(EventTypes.providerUsage, { provider, usage }),
    registerView: (provider, view) => {
      roster.provider(provider, view);
    },
    knowsSession: (sessionId) => roster.entry(sessionId) !== undefined,
  });
  bus.subscribe((event) => {
    if (
      event.type === EventTypes.projectRegistered ||
      event.type === EventTypes.projectUpdated ||
      event.type === EventTypes.projectRemoved
    ) {
      runtime.projectsChanged();
    }
  });
  try {
    await runtime.loadFirstParty();
    await runtime.prepare();
  } catch (error) {
    db.close();
    if (error instanceof RuntimeBootError) {
      log.error("provider_boot_failed", { kind: error.kind });
      throw new BootExit(error.kind === "lock_held" ? ExitCode.anotherCore : ExitCode.fatal);
    }
    log.error("provider_boot_failed", { kind: "unknown", code: errorCode(error) });
    throw new BootExit(ExitCode.fatal);
  }
  // FB-5: SDK title reads (memory only), late-bound like the attention domain.
  let titlesRef: TitleRefresher | undefined;
  const wantTitles = (signal: Signal, changes: readonly Change[]): void => {
    if (!titlesRef) return;
    if (signal.kind === "hook") {
      const event = signal.meta.hook_event_name;
      if (
        (event === "SessionStart" || event === "UserPromptSubmit" || event === "Stop") &&
        changes.some((change) => change.kind === "hookSeen")
      ) {
        titlesRef.want(signal.meta.session_id);
      }
    }
    for (const change of changes) {
      if (change.kind === "session" && change.event === "added") {
        titlesRef.want(change.record.sessionId);
      }
    }
  };

  // The held `PermissionRequest` connections (E03 AD-52); every boot failure path and the
  // shutdown release them before the ingress closes, so no shim is left waiting.
  const held = new HeldHooks();
  // FB-24: ids of the short command-listing runs; their hooks and poll rows are dropped.
  const listingSessions = new ListingSessions();
  const closeIngress = async (ingress: FastifyInstance): Promise<void> => {
    held.releaseAll();
    await ingress.close();
  };
  /** Applies one admitted-or-not hook; true when admitted. */
  const applyHook = (signal: HookSignal): boolean => {
    const admitted = applyAndCommit(sink, signal).some((change) => change.kind === "hookSeen");
    if (admitted) {
      metrics.hookEvent();
      conversationHub?.notify(signal.meta.session_id, signal.meta.transcript_path ?? null);
      if (signal.share) {
        artifacts
          .onHook(signal)
          .catch((error: unknown) =>
            log.error("artifact_share_failed", { code: errorCode(error) }),
          );
      }
    }
    return admitted;
  };

  // Step: single instance, part 2 (exclusive hook port; the ingress applies hooks from here),
  // then lock and hook.url.
  let hookIngress: FastifyInstance;
  try {
    hookIngress = await startHookIngress({
      port: config.hookPort,
      token: hookToken,
      onHook: applyHook,
      ignoreSession: (sessionId) => listingSessions.has(sessionId),
      // E03: a `PermissionRequest` is applied here, then held when the attention domain says so.
      onPermissionRequest: (signal, content, hold) => {
        const admitted = applyHook(signal);
        if (!admitted || attentionRef === null) return { admitted, hold: false };
        const verdict = attentionRef.holdPermission(signal, content, hold.holdId);
        return { admitted, hold: verdict === "hold" };
      },
      held,
      maxHeld: config.attentionMaxHeld,
      onHeldClosed: (holdId) => attentionRef?.connectionClosed(holdId),
      log,
      dev: settings.dev,
      recorder,
    });
  } catch (error) {
    db.close();
    if (errorCode(error) === "EADDRINUSE") {
      log.warn("hook_port_in_use", { port: config.hookPort });
      throw new BootExit(ExitCode.anotherCore);
    }
    log.error("hook_bind_failed", { port: config.hookPort, code: errorCode(error) });
    throw new BootExit(ExitCode.fatal);
  }
  const hookPort = boundPort(hookIngress);
  const lock: LockInfo = { pid: process.pid, epoch, startedAt: new Date().toISOString() };
  writeLock(paths.lock, lock);
  writeHookUrl(paths, hookPort);

  // Attention requests (E03 AD-50): rows a previous run left open are reloaded before any host
  // link exists and settled by the reconcile's `attention` step (story 3.4, AD-56); host frames feed it after the roster applied them; answers go back through
  // the host links (AD-54). It exists before the hosts so a request a host replays during
  // `reconcile(start)` is seen. The paired-socket count is read once the auth state exists.
  let pairedSockets: () => number = () => 0;
  let hostLinks: HostLinks | null = null;
  // The Swttch registry is created below; the responder reaches its route through this seam.
  let attentionPlugin: SwttchRegistry | null = null;
  // P3a (AD-107): the generic request store; the Claude domain is its producer.
  const attentionRequests = new AttentionRequests({
    db,
    bus,
    log,
    roster: { wireIfInRoster: (sessionId, now) => roster.wireIfInRoster(sessionId, now) },
    desk: () => pairedSockets() > 0,
    answers: metrics.answers,
    deviceName: (deviceId) => getDevice(db, deviceId)?.name ?? null,
  });
  const attention = new AttentionDomain({
    requests: attentionRequests,
    db,
    bus,
    log,
    roster: {
      // FB-50: a session inside an ignored folder is not tracked (no requests, no push).
      entry: (sessionId) => {
        const found = claude.entry(sessionId);
        return found && roster.isIgnored(found.record) ? undefined : found;
      },
      wireIfInRoster: (sessionId, now) => roster.wireIfInRoster(sessionId, now),
    },
    responder: new ApprovalResponder({
      link: (sessionId) => hostLinks?.get(sessionId),
      timeoutMs: config.hostCommandTimeoutMs,
      held,
      plugin: {
        send: async (target, request) =>
          attentionPlugin
            ? attentionPlugin.send(target, request)
            : { ok: false, kind: "missing" as const },
        rescan: async () => {
          await attentionPlugin?.rescan();
        },
      },
    }),
    routeOf: (sessionId) => claude.pluginRoute(sessionId),
    pluginAnswerFallback: config.pluginAnswerFallback,
    held,
    matchWaitMs: config.attentionMatchWaitMs,
    hookGraceMs: config.hookGraceMs,
    pollSoon: () => poller?.requestSoon(),
    mono: () => performance.now(),
  });
  attentionRef = attention;
  roster.setAttentionCounter((sessionId) => attentionRequests.count(sessionId));
  try {
    attention.boot();
  } catch (error) {
    log.error("attention_boot_failed", { code: errorCode(error) });
  }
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

  // Host frames reach the attention domain through the sink's `afterApply`.
  const hostSignal = (signal: HostSignal) => {
    applyAndCommit(sink, signal);
  };

  // Step: session hosts (E02 AD-39, AD-44; story 3): the host token, the links and the
  // watcher exist before `reconcile(start)`, whose `hosts` step links every running host.
  // Hosts never depend on the core: shutdown closes the links and leaves every host running.
  let hostToken: string;
  try {
    hostToken = ensureHostToken(paths.hostToken);
  } catch (error) {
    log.error("host_token_failed", { code: errorCode(error) });
    pushSender.stop();
    await closeIngress(hookIngress);
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  const endHostRow = (sessionId: string, reason: string, at: number) => {
    try {
      endHost(db, sessionId, at, reason);
    } catch (error) {
      log.error("host_row_failed", { sessionId, code: errorCode(error) });
    }
  };
  let commandsRef: SessionCommandsService | null = null;
  // FB-72: the model and effort each session runs with (host reports, stored effort, switch
  // records). A change re-sends the session; a new record makes open conversations reload.
  let projectModelsRef: ProjectModelsService | null = null;
  const sessionSettings = new SessionSettings({
    db,
    log,
    onChanged: (sessionId) => {
      const session = roster.wireIfInRoster(sessionId, Date.now());
      if (session) bus.publish(EventTypes.sessionUpdated, { session });
    },
    onEvent: (sessionId) => conversationHub?.reload(sessionId),
  });
  claude.setSettingsWire((sessionId, transcriptModel, transcriptEffort) => {
    const cwd = claude.entry(sessionId)?.record.cwd ?? null;
    return sessionSettings.wire(sessionId, transcriptModel, transcriptEffort, (id) =>
      cwd === null ? id : (projectModelsRef?.displayName(cwd, id) ?? id),
    );
  });
  const links = new HostLinks({
    token: hostToken,
    coreEpoch: epoch,
    commandTimeoutMs: config.hostCommandTimeoutMs,
    log,
    onSignal: hostSignal,
    onPermission: (sessionId, frame) => attention.hostPermission(sessionId, frame),
    onActivity: (sessionId) => conversationHub?.notify(sessionId),
    onCommands: (sessionId, frame) => commandsRef?.hostReported(sessionId, frame),
    onSettings: (sessionId, applied) =>
      sessionSettings.hostReported(sessionId, {
        model: applied.model,
        effort: applied.effort ?? null,
      }),
    onEnded: (sessionId, reason, at) => {
      commandsRef?.forget(sessionId);
      sessionSettings.hostEnded(sessionId);
      endHostRow(sessionId, reason, at);
    },
  });
  hostLinks = links;
  // FB-68: models and effort per project root; filled by the same listing run as the commands.
  const sessionCommands = new SessionCommandsService({
    cwdOf: (sessionId) => claude.entry(sessionId)?.record.cwd ?? null,
    hostAlive: (sessionId) => links.get(sessionId) !== undefined,
    list: createSdkListing({
      claudeBin: config.claudeBin,
      onProject: (cwd, raw) => projectModelsRef?.record(cwd, raw),
    }),
    listing: listingSessions,
    log,
    onChanged: (sessionId, fetchedAt) =>
      bus.publish(EventTypes.sessionCommandsChanged, {
        sessionId,
        fetchedAt: toTime(fetchedAt),
      }),
  });
  commandsRef = sessionCommands;
  const projectModels = new ProjectModelsService({
    warm: (cwd) => sessionCommands.getByCwd(cwd),
  });
  projectModelsRef = projectModels;
  const launcher = new Launcher({
    settings: sessionSettings,
    db,
    roster: claude,
    links,
    log,
    config,
    paths: { hosts: paths.hosts, hostToken: paths.hostToken, logs: paths.logs },
    coreDev: settings.dev,
    uploads,
    onSignal: hostSignal,
    answers: metrics.answers,
    // FB-7: hosts announce themselves to Swttch only with the switch on, the registry dir
    // present and a Swttch of the pinned series seen (now or last time).
    swttchHolder: () =>
      config.swttch.enabled &&
      config.swttch.holder &&
      existsSync(config.swttch.registryDir) &&
      registry.holderPinned()
        ? { registryDir: config.swttch.registryDir }
        : null,
    // FB-7 part 2: "Continue in hub" releases a plugin-held session through Swttch's route.
    takeOver: {
      run: (sessionId) => takeOver.run(sessionId),
      inProgress: (sessionId) => takeOver.inProgress(sessionId),
    },
  });
  const hostWatcher = new HostWatcher({
    hostsDir: paths.hosts,
    links,
    onSignal: hostSignal,
    endHost: endHostRow,
    openHosts: () => openHosts(db),
    isLaunching: (sessionId) => launcher.isLaunching(sessionId),
    known: (sessionId) => claude.entry(sessionId) !== undefined,
    log,
  });

  // Step: sources. Created now so the reconcile can drive them; their schedulers start after
  // the API and admin socket are up. A registry rescan and `pollNow` both work before `start`.
  const registry = new SwttchRegistry({
    enabled: config.swttch.enabled,
    dir: config.swttch.registryDir,
    roots,
    onSignal: (signal) => applyAndCommit(sink, signal),
    onCapabilities: (backends) => {
      try {
        setMeta(db, "swttch_capabilities", JSON.stringify({ backends }));
      } catch (error) {
        log.error("swttch_capabilities_store_failed", { code: errorCode(error) });
      }
    },
    onPin: (pin) => {
      try {
        setMeta(db, "swttch_holder_pin", JSON.stringify(pin));
      } catch (error) {
        log.error("swttch_pin_store_failed", { code: errorCode(error) });
      }
    },
    initialPin: readHolderPin(getMeta(db, "swttch_holder_pin")),
    log,
  });
  attentionPlugin = registry;
  const takeOver = new TakeOver({
    send: (target, request) => registry.send(target, request),
    entryPid: (sessionId) => registry.entryPid(sessionId),
    isAlive,
    rescan: () => registry.rescan(),
    roster: claude,
    endDead: (sessionId, pid) => {
      const at = stampOf(systemClock);
      const probeSignal = { kind: "probe", alive: new Map([[pid, false]]), at } as const;
      commitApplied(sink, probeSignal, claude.endDeadPlugin(sessionId, pid, at.wall));
    },
    log,
  });
  const agentsPoller = new AgentsPoller({
    run: (timeoutMs) => runAgentsJson(config.claudeBin, timeoutMs),
    timeoutMs: config.pollTimeoutMs,
    hasProjects: () => roots().length > 0,
    anyBusy: () => claude.anyBusy(),
    busyMs: config.pollBusyMs,
    idleMs: config.pollIdleMs,
    debounceMs: config.pollDebounceMs,
    minGapMs: config.pollMinGapMs,
    // FB-24: a listing run's own session never becomes a roster row.
    onSignal: (signal) => applyAndCommit(sink, withoutListingRows(signal, listingSessions)),
    onRun: (cpuMs) => metrics.pollRun(cpuMs),
    log,
  });
  poller = agentsPoller;
  const probe = new ProcessProbe({
    livePids: () => claude.livePids(),
    onSignal: (signal) => applyAndCommit(sink, signal),
    onError: (error) =>
      log.error("probe_apply_failed", { name: error instanceof Error ? error.name : "unknown" }),
    onSample: (rows, at) => watchdog.cpuSample(rows, at),
    log,
  });
  const reconciler = new Reconciler({
    bus,
    pollNow: (timeoutMs) => agentsPoller.pollNow(timeoutMs),
    rescanRegistry: () => registry.rescan(),
    probeTick: () => probe.tick(),
    reconcileHosts: (trigger, remainingMs) => hostWatcher.reconcileHosts(trigger, remainingMs),
    reconcileSubagents: () => watchdog.reconcile(),
    reconcileAttention: (trigger, poll) => attentionRequests.reconcile(trigger, poll),
    closeWaits: (trigger, at) =>
      metrics.closeWaits(trigger, at.wall, (sessionId) => {
        return roster.entry(sessionId)?.record.state === "waiting";
      }),
    onBegin: (trigger, at) => metrics.beginReconcile(trigger, at),
    onFinish: (trigger, startedAt, endedAt) => metrics.finishReconcile(trigger, startedAt, endedAt),
    hasProjects: () => roots().length > 0,
    clock: systemClock,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log,
    pollTimeoutMs: config.reconcilePollTimeoutMs,
  });
  const wake = new WakeDetector({
    jumpMs: config.wakeJumpMs,
    tickMs: config.wakeTickMs,
    onWake: () => void reconciler.run("wake"),
    log,
  });
  const titles = new TitleRefresher({
    cwdOf: (sessionId) => claude.entry(sessionId)?.record.cwd ?? null,
    liveIds: () => claude.sessionIds(true),
    // FB-72: the model of the transcript's latest assistant message (tail read, id only).
    readModel: async (sessionId, dir) => {
      const file = locateTranscript(defaultTranscriptRoot(), sessionId, dir);
      return file === null ? null : readLatestModel(file);
    },
    readEffort: async (sessionId, dir) => {
      const file = locateTranscript(defaultTranscriptRoot(), sessionId, dir);
      return file === null ? null : readLatestEffort(file);
    },
    onSignal: (signal) => applyAndCommit(sink, signal),
    log,
  });
  titlesRef = titles;
  const claudeAgent = claudeProvider({
    titles,
    registry,
    poller: agentsPoller,
    probe,
    watchdog,
    hostWatcher,
    links,
    attention,
    held,
  });
  // FB-65: tunnel check, started after the API binds (below); its verdict rides `health.remote`.
  const remoteMonitor = new RemoteMonitor({
    remoteOrigin: config.remoteOrigin,
    apiPort: () => apiPort,
    pathEnv: process.env.PATH,
    onChange: (remote) => {
      claude.setRemoteHealth(remote);
      log.info("remote_check", { state: remote.state, reason: remote.reason });
      bus.publish(EventTypes.healthUpdated, { health: claude.health });
    },
  });
  const stopSources = () => {
    // FB-49 runtime: plugins end with the other sources.
    void runtime.stop().catch(() => undefined);
    remoteMonitor.stop();
    pushSender.stop();
    wake.stop();
    reconciler.stop();
    claudeAgent.stop();
  };

  // Step: reconcile(start), before the API binds: the first snapshot already reflects it.
  const bootAt = Date.now();
  // FB-49 runtime: first-party plugins reconcile inside the same 5 s budget (AD-17); none yet.
  await Promise.all([reconciler.run("start"), runtime.reconcile("start", 5000)]);
  // FB-5: refill the titles dropped from the store (SDK reads, memory only), after the reconcile.
  titles.boot(
    roster
      .rosterSessions(Date.now())
      .map((session) => session.sessionId)
      .filter((sessionId) => claude.entry(sessionId) !== undefined),
  );
  // After the reconcile: requests answered while the core was down are settled by now.
  pushSender.watch(bus);
  pushSender.start(bootAt);

  // Step: auth state (memory only: codes, nonces, tokens, sockets).
  const auth = createAuthState({ db, bus, log });
  pairedSockets = () => auth.sockets.count();

  // Project history: read on request only (the SDK loads on the first read); its outcome
  // drives `health.history` through the sink.
  const transcriptReader = createSdkTranscriptReader();
  const history = new ProjectHistory({
    reader: transcriptReader,
    project: (projectId) => {
      const row = getProject(db, projectId);
      return row
        ? { projectId: row.id, rootPath: row.rootPath, ignoredFolders: row.ignoredFolders ?? [] }
        : null;
    },
    knownCwds: (projectId) => projectSessionCwds(db, projectId),
    session: (sessionId) => roster.entry(sessionId)?.record,
    memoryTitle: (sessionId) => claude.memoryTitle(sessionId),
    historyMs,
    onHealth: (ok) => applyAndCommit(sink, { kind: "historyHealth", ok, at: stampOf(systemClock) }),
    log,
  });

  // Conversations: read on request and while a socket subscribes; never stored (AD-18).
  const unrecognizedCensus = new UnrecognizedCensus();
  const conversationReader = createSdkConversationReader(undefined, {
    hubOrigin: (sessionId) => ({
      uuids: metrics.answers.hubUuids(sessionId),
      hashes: metrics.answers.hubHashes(sessionId),
    }),
    uploadsRoot: uploads.root,
    uploads: (sessionId, uploadId) => {
      const row = uploads.get(uploadId);
      if (!row || row.sessionId !== sessionId) return null;
      return {
        kind: row.kind,
        bytes: row.bytes,
        expiresAt: row.expiresAt,
        gone: row.deletedAt !== null || !existsSync(uploads.pathOf(row)),
      };
    },
    onHubOriginError: (error) => log.error("hub_origin_failed", { code: errorCode(error) }),
    onUnrecognized: (type, subtype) => unrecognizedCensus.add(type, subtype),
  });
  const conversation = new ConversationService({
    reader: conversationReader,
    session: (sessionId) => roster.entry(sessionId)?.record,
    project: (projectId) => {
      const row = getProject(db, projectId);
      return row ? { projectId: row.id, rootPath: row.rootPath } : null;
    },
    projects: roots,
    history,
    settingItems: (sessionId) => sessionSettings.settingItems(sessionId),
    log,
  });
  // The continue guard (E02 story 4, AD-42): where a session lives, its uncached transcript
  // list and a best-effort registry rescan, all available from here on.
  launcher.setContinueSources({
    locate: (sessionId) => conversation.locate(sessionId),
    listSessions: (dir) => transcriptReader.listSessions(dir),
    rescanRegistry: () => registry.rescan(),
  });
  const hub = new ConversationHub({
    service: conversation,
    reader: conversationReader,
    projectRegistered: (projectId) => getProject(db, projectId) !== null,
    debounceMs: config.conversationReadDebounceMs,
    safetyPollMs: config.conversationSafetyPollMs,
    log,
  });
  conversationHub = hub;
  locateSession = (sessionId) => conversation.locate(sessionId);

  // Step: interface API (built, not yet bound), then the admin socket, then the API port: a
  // caller that sees `/api/meta` answer can always reach `admin.sock`. Until the API binds, the
  // admin `apiPort` getter returns the configured port (equal to the bound one unless it is 0).
  const meta: Meta = {
    apiVersion: 1,
    minClientVersion: info.minClientVersion,
    coreVersion: info.coreVersion,
    epoch,
    remoteOrigin: config.remoteOrigin,
  };
  const sender = new MessageSender({
    roster: claude,
    store: roster,
    links,
    plugin: registry,
    answers: metrics.answers,
    uploads,
  });
  messageSender = sender;
  let apiPort = config.apiPort;
  let api: FastifyInstance;
  try {
    api = await buildApi({
      meta: () => meta,
      log,
      db,
      bus,
      auth,
      apiPort: () => apiPort,
      allowedHosts: config.allowedHosts,
      trustForwardedHost: config.trustForwardedHost,
      projects: { homeDir: homedir(), rosterWindowMs },
      // Set by `reconcile(start)` above, before this API binds; later wake reconciles move it.
      snapshotCore: () => ({
        version: info.coreVersion,
        startedAt: lock.startedAt,
        reconciledAt:
          reconciler.reconciledAt === null ? lock.startedAt : toTime(reconciler.reconciledAt),
      }),
      health: () => claude.health,
      roster,
      history,
      conversation,
      conversationHub: hub,
      metrics,
      steer: {
        launcher,
        links,
        plugin: registry,
        sender,
        expectInterrupt: (sessionId) => claude.expectInterrupt(sessionId),
        settings: sessionSettings,
      },
      attention: attentionRequests,
      watchdog,
      commands: sessionCommands,
      models: projectModels,
      artifacts,
      uploads,
      // FB-49 runtime: `Snapshot.providers`.
      providers: () => runtime.info(),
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
    await closeIngress(hookIngress);
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  const admin = buildAdmin({
    meta: () => meta,
    log,
    db,
    auth,
    apiPort: () => apiPort,
    hookPort: () => hookPort,
    pid: process.pid,
    startedAt: lock.startedAt,
    dev: settings.dev,
    push: { enabled: pushEnabled, now: Date.now },
    remote: () => remoteMonitor.current,
    // FB-49 runtime: `GET /admin/v1/providers`.
    providers: () => ({ providers: runtime.adminInfo() }),
    onClockJump: (ms) => wake.injectJump(ms),
    census: () =>
      buildCensus({
        hookFields: () => hookCensus.toJSON(),
        hookFieldSeen: () => hookCensus.seenJSON(),
        unrecognized: () => unrecognizedCensus.toJSON(),
        hostProtocol: HOST_PROTOCOL_VERSION,
        lastRowKeys: () => agentsPoller.lastRowKeys,
        unknownStatuses: () => claude.unknownStatusCensus,
        swttchHealth: () => claude.health.swttch,
        subagentMetaKeys: () => watchdog.metaKeys(),
        swttchCapabilities: () => getMeta(db, "swttch_capabilities"),
        firstRoot: () => listProjects(db)[0]?.rootPath ?? null,
        projectNames: () => listProjects(db).map((row) => row.name),
        sessionKeys: (dir) => sessionKeys(dir),
        log,
      }),
  });
  try {
    await listenAdmin(admin, paths.adminSock);
    // Logged before the API binds: the boot order the boot test pins (admin first).
    log.info("admin_listening");
  } catch (error) {
    log.error("admin_bind_failed", { code: errorCode(error) });
    stopSources();
    await admin.close();
    removeSocketFile(paths.adminSock);
    await api.close();
    await closeIngress(hookIngress);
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
    await admin.close();
    removeSocketFile(paths.adminSock);
    await closeIngress(hookIngress);
    db.close();
    removeLock(paths.lock, lock);
    throw new BootExit(ExitCode.fatal);
  }
  remoteMonitor.start();

  // Step: schedulers (retention, roster sweep, metrics flush and load sampler, Swttch registry,
  // agents poll, process probe, wake tick). The poll continues at its cadence from the
  // reconcile's poll.
  const running: Running = {
    paths,
    log,
    db,
    lock,
    hookIngress,
    api,
    admin,
    auth,
    uploads,
    retentionInFlight: null,
    retentionTimer: setInterval(() => scheduleRetention(running, config), RETENTION_INTERVAL_MS),
    sweepTimer: setInterval(() => {
      try {
        const at = stampOf(systemClock);
        commitChanges(sink, { kind: "sweep", at }, roster.sweep(at));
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
    claudeAgent,
    reconciler,
    wake,
    conversationHub: hub,
    runtime,
    pushSender,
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
  claudeAgent.start();
  wake.start();

  log.info("core_ready", { epoch, apiPort, hookPort, pid: process.pid });
  // FB-49 runtime: first-party plugins start after the API binds; workers start after
  // `core_ready`, so a plugin never delays the core.
  await runtime.startInline();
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
  running.runtime.mute();
  running.pushSender.stop();
  // Stops the poller, probe, registry and watchdog, closes the host links (hosts keep running,
  // AD-39) and gives every held hook 204 before any listener closes (AD-52).
  running.claudeAgent.stop();
  let exitCode: ExitCode = ExitCode.ok;
  try {
    running.auth.sockets.closeAll(1001, "core stopping");
    await Promise.all([running.admin.close(), running.api.close(), running.hookIngress.close()]);
    removeSocketFile(running.paths.adminSock);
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

async function main(): Promise<void> {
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
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("uncaughtException", (error) => {
    running.log.error("uncaught_exception", { code: errorCode(error), name: error.name });
    removeSocketFile(running.paths.adminSock);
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
