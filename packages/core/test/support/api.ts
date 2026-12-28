/** Builds the interface API on a temp store for `inject` and listened-server tests. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventTypes, type Meta, toTime } from "@agent-hub/contract";
import { stampOf, systemClock } from "@agent-hub/platform/clock";
import {
  AttentionDomain,
  type AttentionDomainOptions,
} from "@agent-hub/provider-claude/attention/domain";
import type { ListCommands } from "@agent-hub/provider-claude/commands/listing";
import { ListingSessions } from "@agent-hub/provider-claude/commands/listing";
import type { RawProjectModels } from "@agent-hub/provider-claude/commands/models";
import { ProjectModelsService } from "@agent-hub/provider-claude/commands/models";
import { SessionCommandsService } from "@agent-hub/provider-claude/commands/service";
import { ApprovalResponder } from "@agent-hub/provider-claude/control/approval-responder";
import { Launcher, type LauncherOptions } from "@agent-hub/provider-claude/control/launcher";
import { MessageSender } from "@agent-hub/provider-claude/control/message-sender";
import type { PluginChannel } from "@agent-hub/provider-claude/control/ports";
import { ClaudeConversation } from "@agent-hub/provider-claude/conversation";
import { HeldHooks } from "@agent-hub/provider-claude/hook-ingress/held";
import { HostLinks } from "@agent-hub/provider-claude/host-link/link";
import { ensureHostToken } from "@agent-hub/provider-claude/host-link/token";
import { HostStore } from "@agent-hub/provider-claude/host-store";
import type { Change } from "@agent-hub/provider-claude/sessions";
import type { HookSignal, HostSignal, Signal } from "@agent-hub/provider-claude/signals";
import { applyAndCommit, type RosterSink } from "@agent-hub/provider-claude/sink";
import { memoryStorage } from "@agent-hub/provider-claude/storage";
import type { FetchFn } from "@agent-hub/provider-claude/swttch/capabilities";
import { type RegistryFs, SwttchRegistry } from "@agent-hub/provider-claude/swttch/registry";
import {
  createSdkConversationReader,
  listSessionsIn,
} from "@agent-hub/provider-claude/transcript/index";
import {
  createSubagentFiles,
  type SubagentFiles,
} from "@agent-hub/provider-claude/transcript/subagent-files";
import {
  type AskOutcome,
  DEFAULT_WATCHDOG_CONFIG,
  subagentKey,
  type WatchdogConfig,
  WatchdogDomain,
} from "@agent-hub/provider-claude/watchdog/domain";
import type { FastifyInstance } from "fastify";
import { shortTmpDir } from "../../../../test-support/platform.ts";
import { AuthState } from "../../src/api/auth/state.ts";
import type { WsTimings } from "../../src/api/events-socket.ts";
import { endpointProblem } from "../../src/api/push/endpoint.ts";
import { PushSender } from "../../src/api/push/sender.ts";
import { type ApiContext, buildApi } from "../../src/api/server.ts";
import type { ControlPort } from "../../src/api/steer-control.ts";
import { ArtifactService } from "../../src/domain/artifacts.ts";
import type { Clock } from "../../src/domain/clock.ts";
import { ConversationService } from "../../src/domain/conversation.ts";
import { ConversationHub, type ConversationHubOptions } from "../../src/domain/conversation-hub.ts";
import { HealthState } from "../../src/domain/health.ts";
import { ProjectHistory } from "../../src/domain/history.ts";
import { hubRecords } from "../../src/domain/hub-records.ts";
import { Metrics } from "../../src/domain/metrics/index.ts";
import { PluginTurns } from "../../src/domain/plugin-turns.ts";
import { commitChanges } from "../../src/domain/roster-sink.ts";
import { SessionSettings } from "../../src/domain/session-settings.ts";
import { UploadService, type UploadServiceOptions } from "../../src/domain/uploads.ts";
import { EventBus } from "../../src/events/bus.ts";
import { createLogger, type Logger } from "../../src/log.ts";
import { type Db, openStore } from "../../src/store/db.ts";
import { getDevice, toWireDevice } from "../../src/store/devices.ts";
import { getProject, listProjects, localRoot, ownerPath } from "../../src/store/projects.ts";
import {
  deletePush,
  getPush,
  listPush,
  recordPushFailure,
  recordPushOk,
} from "../../src/store/push.ts";
import { projectSessionCwds } from "../../src/store/sessions.ts";
import { claudeControl } from "./claude-control.ts";
import { claudeRoster, type ClaudeRoster as Roster } from "./claude-roster.ts";
import { checkAnswer, checkEvent } from "./contract.ts";
import { type Http, injectHttp } from "./device-client.ts";
import { claudeHistory } from "./history-sources.ts";
import { pluginGateway } from "./plugin-gateway.ts";
import { FakeSend, FakeTimers } from "./push.ts";
import { FakeConversationSdk, FakeTranscriptReader } from "./transcript.ts";

/** The fake listing run's models: a default alias, an effort-capable model, one without effort. */
export const SYNTHETIC_MODELS: RawProjectModels = {
  models: [
    { value: "default", resolvedModel: "m-alpha-1", displayName: "Default", supportsEffort: true },
    {
      value: "alpha",
      resolvedModel: "m-alpha-1",
      displayName: "Alpha 1",
      description: "A synthetic model",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high"],
    },
    { value: "old", resolvedModel: "m-old", displayName: "Old 0" },
  ],
  applied: { model: "m-alpha-1", effort: "high" },
};

export const TEST_EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
/** A fake API port for `inject` tests; nothing binds it. */
export const FAKE_API_PORT = 48977;

export const META: Meta = {
  apiVersion: 1,
  minClientVersion: "0.1.0",
  coreVersion: "0.1.0",
  epoch: TEST_EPOCH,
};

export interface TestApi {
  app: FastifyInstance;
  db: Db;
  bus: EventBus;
  auth: AuthState;
  log: Logger;
  logLines: string[];
  dir: string;
  /** `Host` the guard accepts. */
  host: string;
  http: Http;
  clock: { now: number };
  /** The roster (no poller runs): feed it with `apply`. */
  roster: Roster;
  /** PIDs the roster's `isAlive` reports as alive (default: every PID). */
  deadPids: Set<number>;
  /** Applies a signal and commits it like the core's sink. */
  apply(signal: Signal): Change[];
  /** The fake transcript reader behind the history route. */
  reader: FakeTranscriptReader;
  history: ProjectHistory;
  /** The fake SDK session functions behind the real conversation reader. */
  conversationSdk: FakeConversationSdk;
  conversation: ConversationService;
  conversationHub: ConversationHub;
  /** Metrics on the test store (freshness from the bus, waits from the sink). */
  metrics: Metrics;
  port: () => number;
  /** Session hosts: links, launcher and a short home under /tmp (socket paths ≤103 bytes). */
  links: HostLinks;
  launcher: Launcher;
  /** The host records the launcher keeps (plugin storage, in memory). */
  hosts: HostStore;
  hostHome: { dir: string; hosts: string; hostToken: string; logs: string; token: string };
  /** Attention requests, fed by the links like the core's. */
  attention: AttentionDomain;
  /** The held `PermissionRequest` connections (story 3.2). */
  held: HeldHooks;
  /** Tracked subagents (E04); the sink hands it every signal like the core's. */
  watchdog: WatchdogDomain;
  /** Session command lists (FB-24) with a fake listing run; `listCalls` counts its runs. */
  commands: SessionCommandsService;
  /** FB-68: models per project root (filled by the fake listing run). */
  models: ProjectModelsService;
  listing: ListingSessions;
  listCalls: Array<{ cwd: string; sessionId: string }>;
  /** Shared artifacts; `apply` hands it admitted share hooks like the core's ingress. */
  artifacts: ArtifactService;
  /** FB-62 upload store, on `<dir>/uploads`. */
  uploads: UploadService;
  /** Web Push (story 6.3): the sender with fake timers and a recording send. */
  push: { sender: PushSender; send: FakeSend; timers: FakeTimers };
  /**
   * The real Swttch registry adapter when `swttch` was given (not started: tests call
   * `rescan`), else null.
   */
  registry: SwttchRegistry | null;
  /**
   * Applies a hook like the core's ingress (roster first, then the artifact service when it was
   * admitted) and resolves once a share was recorded or refused.
   */
  hook(signal: HookSignal): Promise<Change[]>;
  /**
   * A second API over the same store, as after a restart of the core: nothing is in flight.
   * Closed with the first one.
   */
  restart(): Promise<FastifyInstance>;
  close(): Promise<void>;
}

export interface TestApiOptions {
  /** The subagent trace files (E04); default: the real adapter over the filesystem. */
  subagentFiles?: SubagentFiles;
  /** Attention domain options over the test defaults (story 3.2: `matchWaitMs`, `pollSoon`, …). */
  attention?: Partial<
    Pick<
      AttentionDomainOptions,
      "matchWaitMs" | "hookGraceMs" | "pollSoon" | "mono" | "holdTerminal" | "pluginAnswerFallback"
    >
  >;
  /** Watchdog thresholds over the defaults (E04 story 2). */
  watchdog?: Partial<WatchdogConfig>;
  /** The watchdog's clock for ticks, samples and reconciles (default: the system clock). */
  watchdogClock?: Clock;
  /** Replaces the watchdog's send path (default: the real router-backed sender). */
  watchdogSend?: (sessionId: string, text: string) => Promise<AskOutcome>;
  webDist?: string;
  /** FB-106: the state of the folder of one's own interface. */
  ownInterface?: NonNullable<ApiContext["ownInterface"]>;
  /** FB-83 R6: files of other computers' sessions. */
  machineFiles?: NonNullable<ApiContext["machineFiles"]>;
  allowedHosts?: string[];
  /** The tunnel origin (AD-71); shows in `meta` and joins the guard's remote set. */
  remoteOrigin?: string;
  trustForwardedHost?: boolean;
  tokenTtlMs?: number;
  wsTimings?: Partial<WsTimings>;
  /** Use a controllable clock (starts at real now). */
  fakeClock?: boolean;
  /** Listen on 127.0.0.1:0 (for WebSocket tests). */
  listen?: boolean;
  /** `$HOME` for the project rules (default: a dir that is never registered). */
  homeDir?: string;
  rosterWindowMs?: number;
  historyMs?: number;
  /** Conversation hub timings and hooks (defaults: the core's). */
  conversation?: Partial<Omit<ConversationHubOptions, "service" | "reader">>;
  /** Launcher config (defaults: the core's, `claudeBin` = `/bin/sh`). */
  launcher?: Partial<LauncherOptions["config"]>;
  /** FB-7: the launcher's holder gate (default: none, hosts do not register). */
  swttchHolder?: LauncherOptions["swttchHolder"];
  /** FB-7 part 2: the launcher's take-over phase (default: none, `takeOver` is refused). */
  takeOver?: LauncherOptions["takeOver"];
  /** `hostCommandTimeoutMs` of the links (default 5000). */
  hostCommandTimeoutMs?: number;
  /** Env the launcher cleans for hosts (default: process.env). */
  hostEnv?: NodeJS.ProcessEnv;
  /** FB-62 upload store options over the defaults (`root` is `<dir>/uploads`). */
  uploads?: Partial<
    Pick<
      UploadServiceOptions,
      | "ttlMs"
      | "maxTotalBytes"
      | "freeDiskFloorBytes"
      | "freeBytes"
      | "isLive"
      | "sessionExists"
      | "idleMs"
    >
  >;
  /** `artifactMaxBytes` (default 20 MiB). */
  artifactMaxBytes?: number;
  /** FB-24: the fake listing run (default: a synthetic two-item list). */
  listCommands?: ListCommands;
  /** FB-68: what the fake listing run reports as models (default: a synthetic list); null = none. */
  listModels?: RawProjectModels | null;
  /** FB-49 P8: the usage service behind the usage route and `providers.refreshUsage`. */
  usage?: NonNullable<ApiContext["usage"]>;
  /** FB-83: what a `core` device must not see (default: nothing). */
  foreign?: NonNullable<ApiContext["foreign"]>;
  /** FB-83: called for every registered route. */
  onRoute?: NonNullable<ApiContext["onRoute"]>;
  /** Called for every registered command with its schema and body limit. */
  onCommand?: NonNullable<ApiContext["onCommand"]>;
  /** The test publishes events of its own on the bus: do not compare them with the contract. */
  syntheticEvents?: boolean;
  /** Replaces the sender-backed control port of the steer commands. */
  control?: ControlPort;
  /** FB-83 R5: the commands of another computer. */
  machineCommands?: NonNullable<ApiContext["machineCommands"]>;
  /** FB-99: replaces the fixed test `Meta` (for a value that changes while it runs). */
  meta?: () => Meta;
  /** FB-99: the service behind `GET /remote` and `remote.*`. */
  remote?: NonNullable<ApiContext["remote"]>;
  /** FB-116: the computers behind the road, and its limits. */
  gateway?: NonNullable<ApiContext["gateway"]>;
  gatewayLimits?: NonNullable<ApiContext["gatewayLimits"]>;
  /** FB-83: the service behind `/machines*` and `machines.*`. */
  machines?: NonNullable<ApiContext["machines"]>;
  /** FB-104: folders and projects of another computer. */
  machineProjects?: NonNullable<ApiContext["machineProjects"]>;
  /** FB-49 P6: the launch candidates route. */
  launch?: NonNullable<ApiContext["launch"]>;
  /** FB-64: the update service behind `GET /updates` and `updates.*`. */
  updates?: NonNullable<ApiContext["updates"]>;
  /** FB-126: the service behind `hub.configure`. */
  deviceName?: NonNullable<ApiContext["deviceName"]>;
  /** FB-108: told of requests and running commands. */
  use?: NonNullable<ApiContext["use"]>;
  /** FB-49 P11: the session context route's reader. */
  sessionContext?: NonNullable<ApiContext["sessionContext"]>;
  /** The folder listing (default: the real child process). */
  folderRunner?: NonNullable<ApiContext["folderRunner"]>;
  /** Web Push config over the defaults: `enabled`, `endpointHosts`, `delayMs`. */
  push?: { enabled?: boolean; endpointHosts?: string[]; delayMs?: number };
  /**
   * A real Swttch registry adapter on a fake registry dir (E02 story 5): its signals are applied
   * like the core's and it is the plugin send path. Without it the send path is a stub no test
   * reaches (the router answers first).
   */
  swttch?: {
    fs: RegistryFs;
    /** The registry dir the fake fs serves (default `/reg`). */
    dir?: string;
    isAlive?: (pid: number) => boolean;
    fetch?: FetchFn;
    controlTimeoutMs?: number;
    timeoutMs?: number;
  };
}

/** `Snapshot.core` the test API reports. */
export const TEST_CORE_STARTED_AT = "2026-12-01T10:00:00.000Z";

export async function createTestApi(options: TestApiOptions = {}): Promise<TestApi> {
  const dir = mkdtempSync(join(tmpdir(), "ah-api-"));
  const logLines: string[] = [];
  // Every level goes to `logLines` (mirrored), so tests can search the log for secrets.
  const capture: Logger = createLogger({
    dir: null,
    mirrorToStderr: true,
    stderr: (line) => logLines.push(line),
  });
  const db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  const clock = { now: Date.now() };
  const now = options.fakeClock ? () => clock.now : Date.now;
  const metrics = new Metrics({ db, log: capture, now });
  const bus = new EventBus({ epoch: TEST_EPOCH, now, onSample: metrics.onSample });
  if (!options.syntheticEvents) bus.subscribe(checkEvent);
  const auth = new AuthState({
    db,
    bus,
    log: capture,
    now,
    ...(options.tokenTtlMs === undefined ? {} : { tokenTtlMs: options.tokenTtlMs }),
  });
  const deadPids = new Set<number>();
  const roster = claudeRoster({
    roots: () =>
      listProjects(db).map((row) => ({
        projectId: row.id,
        rootPath: ownerPath(row),
        ignoredFolders: row.ignoredFolders ?? [],
        sleepSweepMs: row.sleepSweepMs ?? null,
      })),
    isAlive: (pid) => !deadPids.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: options.rosterWindowMs ?? 48 * 3_600_000,
    historyMs: options.historyMs ?? 90 * 24 * 3_600_000,
    log: capture,
    hasOpenQuestion: (sessionId) => attentionRef?.hasOpenQuestion(sessionId) ?? false,
    // The batch commits like `main.ts`'s `onSession` (rows, then events under the origin).
    onCommit: (signal, changes) =>
      commitChanges({ db, bus, log: capture, metrics }, signal, changes),
  });
  // Open E03 requests carrying an `agentId` pause that subagent's silence clock (AD-64); the
  // attention domain is created below, so the read is late-bound.
  let attentionRef: AttentionDomain | null = null;
  let sender: MessageSender | null = null;
  let controlRef: ControlPort | null = null;
  const watchdog = new WatchdogDomain({
    db,
    bus,
    log: capture,
    roster,
    files: options.subagentFiles ?? createSubagentFiles(),
    silence: metrics.silence,
    asks: metrics.asks,
    falseAlarms: metrics.falseAlarms,
    send:
      options.watchdogSend ??
      ((sessionId, text) =>
        controlRef
          ? controlRef.message({ sessionId, text, origin: "watchdog" })
          : Promise.reject(new Error("message sender not ready"))),
    cliPid: (sessionId) => roster.cliPid(sessionId),
    openAgentWaits: () => {
      const waits = new Set<string>();
      for (const request of attentionRef?.openSummaries() ?? []) {
        if (request.agentId) waits.add(subagentKey(request.sessionId, request.agentId));
      }
      return waits;
    },
    ...(options.watchdog ? { config: { ...DEFAULT_WATCHDOG_CONFIG, ...options.watchdog } } : {}),
    ...(options.watchdogClock ? { clock: options.watchdogClock } : {}),
  });
  roster.setSubagentCounter((sessionId) => watchdog.counts(sessionId));
  watchdog.boot();
  const healthState = new HealthState(bus);
  const turns: PluginTurns = new PluginTurns({
    answers: metrics.answers,
    roster: { entry: (sessionId) => roster.store.entry(sessionId) },
    setTurnEnd: () => {},
    drop: () => {},
  });
  const composed = (sessionId: string, hubMessageId: string, promptHash: string) =>
    turns.composed("claude", sessionId, hubMessageId, promptHash);
  const sink: RosterSink = {
    turn: (ev, data) => {
      const { sessionId, at } = data;
      if (ev === "turn.ended") turns.ended("claude", sessionId, at, false);
      else turns.started("claude", sessionId, at, data.promptHash);
    },
    roster,
    bus,
    log: capture,
    metrics,
    watchdog,
    // The batch is committed inside `apply`: the observers follow at once.
    schedule: (run) => run(),
    // As the core: what the plugin reports of its health is merged and published.
    report: (data) => healthState.apply(data),
    // As the core: the attention domain sees every signal after the roster and the watchdog.
    afterApply: (signal) => attentionRef?.signal(signal),
  };
  const reader = new FakeTranscriptReader();
  const history = new ProjectHistory({
    defaultProvider: "claude",
    plugins: claudeHistory(reader, {
      onHistory: (ok) =>
        applyAndCommit(sink, { kind: "historyHealth", ok, at: { wall: now(), mono: now() } }),
      heldTitle: (sessionId) => roster.heldTitle(sessionId),
    }),
    project: (projectId) => {
      const row = getProject(db, projectId);
      return row ? { projectId: row.id, rootPath: ownerPath(row) } : null;
    },
    knownCwds: (projectId) => projectSessionCwds(db, projectId, "claude"),
    session: (sessionId) => roster.store.entry(sessionId)?.record,
    historyMs: options.historyMs ?? 90 * 24 * 3_600_000,
    log: capture,
    clock: now,
  });
  const conversationSdk = new FakeConversationSdk();
  const conversationReader = createSdkConversationReader(conversationSdk);
  const registered = () =>
    listProjects(db).map((row) => ({ projectId: row.id, rootPath: ownerPath(row) }));
  const project = (projectId: string) => {
    const row = getProject(db, projectId);
    return row ? { projectId: row.id, rootPath: ownerPath(row) } : null;
  };
  const session = (sessionId: string) => roster.store.entry(sessionId)?.record;
  // FB-49 P5: the core's service reads through the (in-process) Claude plugin's ops.
  const claudeConversation = new ClaudeConversation({
    reader: conversationReader,
    session,
    project,
    projects: registered,
    list: (dirs) => listSessionsIn(reader, dirs),
    folders: (projectId) => roster.foldersOf(projectId),
    log: capture,
  });
  const conversation = new ConversationService({
    defaultProvider: () => "claude",
    gateway: pluginGateway({
      conversation: claudeConversation,
      providerOf: (sessionId) => session(sessionId)?.provider ?? null,
    }),
    session,
    project,
    projects: registered,
    history,
    // Late-bound: the upload store is built below.
    hubRecords: (sessionId) => hubRecords({ db, answers: metrics.answers, uploads }, sessionId),
    // Late-bound: the settings records are built below.
    settingItems: (sessionId) => settings.settingItems(sessionId),
    log: capture,
  });
  const conversationHub = new ConversationHub({
    service: conversation,
    projectRegistered: (projectId) => getProject(db, projectId) !== null,
    log: capture,
    ...options.conversation,
  });
  const hostDir = realpathSync(shortTmpDir("ah-s-"));
  const hostHome = {
    dir: hostDir,
    hosts: join(hostDir, "hosts"),
    hostToken: join(hostDir, "host.token"),
    logs: join(hostDir, "logs"),
    token: "",
  };
  mkdirSync(hostHome.hosts, { recursive: true, mode: 0o700 });
  mkdirSync(hostHome.logs, { recursive: true });
  hostHome.token = ensureHostToken(hostHome.hostToken);
  const held = new HeldHooks();
  // The Swttch registry (if the test has one) is created below the attention domain.
  let attentionPlugin: PluginChannel | null = null;
  const attention = new AttentionDomain({
    db,
    bus,
    log: capture,
    roster,
    responder: new ApprovalResponder({
      link: (sessionId) => links.get(sessionId),
      timeoutMs: options.hostCommandTimeoutMs ?? 5000,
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
    routeOf: (sessionId) => roster.pluginRoute(sessionId),
    desk: () => auth.sockets.count() > 0,
    answers: metrics.answers,
    deviceName: (deviceId) => getDevice(db, deviceId)?.name ?? null,
    now,
    held,
    hookGraceMs: 1000,
    ...(options.attention ?? {}),
  });
  attentionRef = attention;
  roster.setAttentionCounter((sessionId) => attention.count(sessionId));
  attention.boot();
  const artifacts = new ArtifactService({
    defaultProvider: () => "claude",
    db,
    bus,
    log: capture,
    roster,
    projectRoot: (projectId) => {
      const row = getProject(db, projectId);
      return row ? localRoot(row) : null;
    },
    locate: (sessionId) => conversation.locate(sessionId),
    maxBytes: options.artifactMaxBytes ?? 20 * 1024 * 1024,
    now,
  });
  roster.setArtifactCounter((sessionId) => artifacts.count(sessionId));
  const uploads = new UploadService({
    db,
    log: capture,
    root: join(dir, "uploads"),
    now,
    // Tests do not depend on the disk the suite runs on unless they say so.
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    sessionExists: (sessionId) =>
      db.prepare("SELECT 1 AS x FROM sessions WHERE session_id = ?").get(sessionId) !== undefined,
    isLive: () => false,
    ...options.uploads,
  });
  const hostSignal = (signal: HostSignal) => {
    applyAndCommit(sink, signal);
  };
  /** As the plugin's wiring: a mode a host told, or one a switch of the hub applied (FB-110). */
  const modeApplied = (sessionId: string, mode: string | null, switched: boolean) => {
    hostSignal({ kind: "mode", sessionId, mode, switched, at: stampOf(systemClock) });
  };
  let commandsRef: SessionCommandsService | null = null;
  const hosts = new HostStore(memoryStorage());
  const links = new HostLinks({
    token: hostHome.token,
    coreEpoch: TEST_EPOCH,
    commandTimeoutMs: options.hostCommandTimeoutMs ?? 5000,
    log: capture,
    onSignal: hostSignal,
    onPermissionMode: (sessionId, mode, switched) => modeApplied(sessionId, mode, switched),
    onPermission: (sessionId, frame) => attention.hostPermission(sessionId, frame),
    onActivity: (sessionId) => conversationHub.changed(sessionId),
    onCommands: (sessionId, frame) => commandsRef?.hostReported(sessionId, frame),
    onEnded: (sessionId, reason) => {
      if (hosts.end(sessionId)) capture.info("host_record_ended", { sessionId, reason });
    },
  });
  const launcher = new Launcher({
    db,
    hosts,
    roster,
    links,
    log: capture,
    config: {
      claudeBin: process.platform === "win32" ? process.execPath : "/bin/sh",
      maxHosts: 12,
      launchTimeoutMs: 20_000,
      allowBypassLaunch: false,
      hostIdleStopMin: 60,
      ...options.launcher,
    },
    paths: { hosts: hostHome.hosts, hostToken: hostHome.hostToken, logs: hostHome.logs },
    coreDev: false,
    uploadsTtlHours: () => uploads.ttlHours,
    composed,
    onSignal: hostSignal,
    ...(options.hostEnv ? { env: options.hostEnv } : {}),
    ...(options.swttchHolder ? { swttchHolder: options.swttchHolder } : {}),
    ...(options.takeOver ? { takeOver: options.takeOver } : {}),
  });
  // As the core: the continue guard reads the conversation locator and the (fake) transcript
  // list; tests feed registry signals with `apply` (no rescan unless a test sets one).
  launcher.setContinueSources({
    locate: (sessionId, at) => claudeConversation.locate(sessionId, at),
    listSessions: (dir) => reader.listSessions(dir),
  });
  const registry = options.swttch
    ? new SwttchRegistry({
        enabled: true,
        dir: options.swttch.dir ?? "/reg",
        roots: registered,
        onSignal: (signal) => applyAndCommit(sink, signal),
        log: capture,
        fs: options.swttch.fs,
        ...(options.swttch.isAlive ? { isAlive: options.swttch.isAlive } : {}),
        ...(options.swttch.fetch ? { fetch: options.swttch.fetch } : {}),
        ...(options.swttch.controlTimeoutMs === undefined
          ? {}
          : { controlTimeoutMs: options.swttch.controlTimeoutMs }),
        ...(options.swttch.timeoutMs === undefined ? {} : { timeoutMs: options.swttch.timeoutMs }),
      })
    : null;
  attentionPlugin = registry;
  const plugin: PluginChannel = registry ?? {
    send: () => Promise.reject(new Error("no Swttch registry in this test API")),
    rescan: () => Promise.reject(new Error("no Swttch registry in this test API")),
  };
  const meta: Meta =
    options.remoteOrigin === undefined ? META : { ...META, remoteOrigin: options.remoteOrigin };
  sender = new MessageSender({
    roster,
    store: roster.store,
    links,
    plugin,
    composed,
    uploadsTtlHours: () => uploads.ttlHours,
  });
  const pushSend = new FakeSend();
  const pushTimers = new FakeTimers();
  const pushHosts = options.push?.endpointHosts ?? ["push.example.test"];
  const pushSender = new PushSender({
    openRequests: () =>
      attention.openSummaries().map((summary) => ({
        id: summary.id,
        openedAt: Date.parse(summary.openedAt),
      })),
    store: {
      list: () => listPush(db),
      get: (deviceId) => getPush(db, deviceId),
      ok: (deviceId, endpoint, at) => recordPushOk(db, deviceId, endpoint, at),
      failed: (deviceId, endpoint, at) => recordPushFailure(db, deviceId, endpoint, at),
      remove: (deviceId, endpoint) => deletePush(db, deviceId, endpoint),
    },
    send: pushSend.send,
    endpointOk: (endpoint) => endpointProblem(endpoint, pushHosts) === null,
    onRemoved: (deviceId) => {
      const row = getDevice(db, deviceId);
      if (row) bus.publish(EventTypes.deviceUpdated, { device: toWireDevice(row, false) });
    },
    timers: pushTimers,
    now,
    delayMs: options.push?.delayMs ?? 3000,
    log: capture,
  });
  const listing = new ListingSessions();
  let modelsRef: ProjectModelsService | null = null;
  const listCalls: Array<{ cwd: string; sessionId: string }> = [];
  const commands = new SessionCommandsService({
    cwdOf: (sessionId) => roster.store.entry(sessionId)?.record.cwd ?? null,
    hostAlive: (sessionId) => links.get(sessionId) !== undefined,
    list: async (cwd, sessionId, signal) => {
      listCalls.push({ cwd, sessionId });
      if (options.listModels !== null) {
        modelsRef?.record(cwd, options.listModels ?? SYNTHETIC_MODELS);
      }
      if (options.listCommands) return options.listCommands(cwd, sessionId, signal);
      return [
        {
          name: "synthetic-skill",
          description: "A synthetic skill (project)",
          descriptionEnding: " (project)",
        },
        { name: "synthetic-builtin", description: "A built-in", builtin: true },
      ];
    },
    listing,
    log: capture,
    onChanged: (sessionId, fetchedAt) =>
      bus.publish(EventTypes.sessionCommandsChanged, { sessionId, fetchedAt: toTime(fetchedAt) }),
    now,
  });
  commandsRef = commands;
  // FB-72: the model/effort records, wired like main.ts does.
  const settings = new SessionSettings({ db, now });
  roster.setSettingsWire((sessionId, transcriptModel, transcriptEffort) =>
    settings.wire(sessionId, transcriptModel, transcriptEffort, (id) => id),
  );
  const models = new ProjectModelsService({
    warm: (cwd, refresh) => commands.getByCwd(cwd, { refresh: refresh === true }),
    now,
  });
  modelsRef = models;
  const control = claudeControl({
    side: {
      sender,
      expectInterrupt: (sessionId) => roster.expectInterrupt(sessionId),
      models,
      cwdOf: (sessionId) => roster.store.entry(sessionId)?.record.cwd ?? null,
      launcher,
      modeApplied: (sessionId, mode) => modeApplied(sessionId, mode, true),
      projectIdOf: (root) => listProjects(db).find((row) => localRoot(row) === root)?.id ?? null,
      rosterHas: (sessionId) => roster.store.entry(sessionId) !== undefined,
      claudeUsable: () => true,
    },
    turns,
    providerOf: (sessionId) => roster.store.entry(sessionId)?.record.provider ?? null,
    uploads,
    launch: options.launch ?? { pick: async () => "claude" },
    rootOf: (projectId) => {
      const row = getProject(db, projectId);
      return row ? localRoot(row) : null;
    },
    effort: settings,
    log: capture,
    shown: (sessionId) => roster.wireSession(sessionId) !== null,
    placeOf: (sessionId) =>
      conversation.locate(sessionId).then(
        (located) => conversation.placeOf(located),
        () => ({}),
      ),
  });
  controlRef = control;
  let port = FAKE_API_PORT;
  const context: ApiContext = {
    meta: options.meta ?? (() => meta),
    log: capture,
    webDist: options.webDist ?? join(dir, "no-web"),
    ...(options.ownInterface ? { ownInterface: options.ownInterface } : {}),
    ...(options.machineFiles ? { machineFiles: options.machineFiles } : {}),
    db,
    bus,
    auth,
    apiPort: () => port,
    allowedHosts: options.allowedHosts ?? [],
    ...(options.trustForwardedHost === undefined
      ? {}
      : { trustForwardedHost: options.trustForwardedHost }),
    ...(options.wsTimings ? { wsTimings: options.wsTimings } : {}),
    projects: {
      homeDir: options.homeDir ?? join(dir, "home"),
      rosterWindowMs: options.rosterWindowMs ?? 48 * 3_600_000,
    },
    snapshotCore: () => ({
      version: META.coreVersion,
      startedAt: TEST_CORE_STARTED_AT,
      reconciledAt: TEST_CORE_STARTED_AT,
    }),
    health: () => roster.health,
    roster,
    history,
    conversation,
    conversationHub,
    metrics,
    steer: { settings, control: options.control ?? control },
    ...(options.machineCommands ? { machineCommands: options.machineCommands } : {}),
    attention,
    watchdog,
    commands,
    models,
    artifacts,
    uploads,
    ...(options.foreign ? { foreign: options.foreign } : {}),
    ...(options.onRoute ? { onRoute: options.onRoute } : {}),
    ...(options.onCommand ? { onCommand: options.onCommand } : {}),
    onAnswer: checkAnswer,
    ...(options.remote ? { remote: options.remote } : {}),
    ...(options.machines ? { machines: options.machines } : {}),
    ...(options.gateway ? { gateway: options.gateway } : {}),
    ...(options.gatewayLimits ? { gatewayLimits: options.gatewayLimits } : {}),
    ...(options.machineProjects ? { machineProjects: options.machineProjects } : {}),
    ...(options.launch ? { launch: options.launch } : {}),
    ...(options.usage ? { usage: options.usage } : {}),
    ...(options.updates ? { updates: options.updates } : {}),
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
    ...(options.use ? { use: options.use } : {}),
    ...(options.folderRunner ? { folderRunner: options.folderRunner } : {}),
    ...(options.sessionContext ? { sessionContext: options.sessionContext } : {}),
    push: {
      enabled: options.push?.enabled ?? true,
      vapidPublicKey: "B".padEnd(87, "A"),
      endpointHosts: pushHosts,
      sender: pushSender,
    },
  };
  const app = await buildApi(context);
  const restarted: FastifyInstance[] = [];
  if (options.listen) {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    port = typeof address === "object" && address ? address.port : 0;
  }
  const host = `localhost:${port}`;
  return {
    app,
    db,
    bus,
    auth,
    log: capture,
    logLines,
    dir,
    host,
    http: injectHttp(app, host),
    clock,
    roster,
    deadPids,
    apply: (signal) => applyAndCommit(sink, signal),
    hook: async (signal) => {
      const changes = applyAndCommit(sink, signal);
      if (changes.some((change) => change.kind === "hookSeen")) await artifacts.onHook(signal);
      return changes;
    },
    reader,
    history,
    conversationSdk,
    conversation,
    conversationHub,
    metrics,
    port: () => port,
    links,
    launcher,
    hosts,
    hostHome,
    attention,
    held,
    watchdog,
    commands,
    models,
    listing,
    listCalls,
    artifacts,
    uploads,
    push: { sender: pushSender, send: pushSend, timers: pushTimers },
    registry,
    async restart() {
      const next = await buildApi(context);
      restarted.push(next);
      return next;
    },
    async close() {
      pushSender.stop();
      attention.stop();
      held.releaseAll();
      registry?.stop();
      links.closeAll();
      rmSync(hostDir, { recursive: true, force: true });
      conversationHub.stop();
      auth.sockets.closeAll(1001, "test end");
      auth.relays.closeAll(1001, "test end");
      await app.close();
      for (const next of restarted) await next.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A paired and signed-in device through the admin path (`auth.createPairingCode`). */
export async function pairedDevice(api: TestApi, name = "Test device") {
  const { DeviceClient } = await import("./device-client.ts");
  const client = await DeviceClient.create(api.http);
  const code = api.auth.createPairingCode(api.port());
  await client.pair(code.code, name);
  await client.signIn();
  return client;
}
