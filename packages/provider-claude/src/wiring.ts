/**
 * The Claude provider's parts and their boot phases (FB-49 P4, AD-102). This is what `main.ts`
 * built by hand before the package existed, moved here in the same order:
 *
 * - `prepare` — takes the exclusive resource: the hook token, then the hook port (the second
 *   single-instance lock, AD-1); the ingress applies hooks from this moment. A bound port is
 *   `lock_held`. It then builds the attention domain, the host links, the Swttch registry, the
 *   poller, the probe and the rest, builds its session store from the core's seed and, when all
 *   of it stands, writes `hook.url`; it answers with the bound port.
 * - `reconcile` — the registry rescan, the agents poll, the process probe and the host link
 *   step (`ClaudeReconcileSteps`); the core settles subagents, attention and waits after it.
 * - `start` — the schedulers (registry, poller, probe, watchdog, host watcher, titles).
 * - `stop` — sources stop and held hooks are released before the ingress closes (AD-52).
 *
 * Nothing here is reachable from the core except through `ClaudeWiring` (the core's seam).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AdminCensus } from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import {
  type EventData,
  type OpArgs,
  type OpValue,
  ProviderError,
  type StoredOwnSession,
} from "@agent-hub/contract/provider/v2";
import type { ClaudeCoreDeps, ClaudeWiring } from "@agent-hub/core/internal/providers/first-party";
import { getMeta, setMeta } from "@agent-hub/core/internal/store/db";
import { getProject, listProjects, localRoot } from "@agent-hub/core/internal/store/projects";
import { stampOf, systemClock } from "@agent-hub/platform/clock";
import { ipc } from "@agent-hub/platform/ipc";
import type { Logger } from "@agent-hub/platform/log";
import {
  type ContextFrame,
  HOST_PROTOCOL_VERSION,
  type PromptSuggestionFrame,
  type RateLimitFrame,
} from "@agent-hub/session-host/protocol";
import type { ClaudeAccount } from "./account.ts";
import { AgentsPoller, runAgentsJson } from "./agents-poller/poller.ts";
import { AttentionDomain } from "./attention/domain.ts";
import { buildCensus } from "./census.ts";
import { createSdkListing, ListingSessions, withoutListingRows } from "./commands/listing.ts";
import { ProjectModelsService } from "./commands/models.ts";
import { SessionCommandsService } from "./commands/service.ts";
import { type ContextReading, contextReadingOf } from "./context/transcript.ts";
import { ApprovalResponder } from "./control/approval-responder.ts";
import { UPLOAD_TTL_HOURS } from "./control/attachment-text.ts";
import { claudeExe, Launcher, resolveClaudeExe } from "./control/launcher.ts";
import { MessageSender } from "./control/message-sender.ts";
import { TakeOver } from "./control/take-over.ts";
import type { ControlSide } from "./control-ops.ts";
import { ClaudeConversation } from "./conversation.ts";
import { defaultTranscriptRoot } from "./conversation-watch.ts";
import { dataPaths, writeHookUrl } from "./data-dir.ts";
import type { HookGapWatch } from "./hook-gap.ts";
import { HookCensus } from "./hook-ingress/census.ts";
import {
  HOOK_SOCKET_NAME,
  type HookChannel,
  refreshInstalledShims,
  retireExposedToken,
  SHIM_SOURCES,
  startHookChannel,
} from "./hook-ingress/channel.ts";
import { HeldHooks } from "./hook-ingress/held.ts";
import { createHookRecorder, type HookRecorder } from "./hook-ingress/record.ts";
import { ensureHookToken } from "./hook-ingress/token.ts";
import { installedScriptCheck } from "./hooks-off.ts";
import { HostLinks } from "./host-link/link.ts";
import { ensureHostToken } from "./host-link/token.ts";
import { HostWatcher } from "./host-link/watch.ts";
import { HostStore } from "./host-store.ts";
import { claudeProvider } from "./index.ts";
import type { ClaudeOptions } from "./options.ts";
import { PermissionModes } from "./permission-modes.ts";
import { isAlive, ProcessProbe } from "./process-probe.ts";
import type { ReadSide } from "./read-ops.ts";
import { ClaudeReconcileSteps } from "./reconcile-steps.ts";
import { type Change, ClaudeSessions } from "./sessions.ts";
import type { HookSignal, HostSignal, Signal } from "./signals.ts";
import {
  afterObservers,
  applyAndCommit,
  commitApplied,
  type RosterSink,
  sessionsCommitted,
  settled,
} from "./sink.ts";
import type { PluginStorage } from "./storage.ts";
import { type HolderPin, SwttchRegistry } from "./swttch/registry.ts";
import { swttchConfigFor } from "./swttch/supported.ts";
import {
  createSdkConversationReader,
  createSdkTranscriptReader,
  createSubagentFiles,
  listSessionsIn,
  sessionKeys,
  UnrecognizedCensus,
} from "./transcript/index.ts";
import { latestModelOf, readLatestEffort, readTail } from "./transcript/model.ts";
import { locateTranscript } from "./transcript/stitch.ts";
import { TitleRefresher } from "./transcript/titles.ts";
import { subagentKey, WatchdogDomain } from "./watchdog/domain.ts";

/** The plugin's storage keys of what Swttch told (FB-94; `meta` holds them too). */
const SWTTCH_PIN_KEY = "swttchHolderPin";
const SWTTCH_CAPABILITIES_KEY = "swttchCapabilities";

/** The reconcile step budget when the core passes none (never in practice). */
const DEFAULT_RECONCILE_BUDGET_MS = 5000;

/** A failure `prepare` reports to the runtime; `lock_held` means another core owns the port. */
export class ClaudePrepareError extends Error {
  readonly code: "lock_held" | "prepare_failed";
  constructor(code: "lock_held" | "prepare_failed") {
    super(code);
    this.name = "ClaudePrepareError";
    this.code = code;
  }
}

/** The phases the plugin's ops call; built once per connect, nothing is bound until `prepare`. */
export interface ClaudePhases {
  prepare(options: ClaudeOptions): Promise<{ hookPort: number }>;
  /** Op `census`: what doctor's drift checks read; null until `prepare` has built the parts. */
  census(): Promise<AdminCensus> | null;
  /** FB-107: the hub gets no hooks: no hook channel, or the installed script is unusable. */
  hooksOff(): boolean;
  /** The registered projects changed: the sessions of a project that is gone leave the store. */
  projectsSet(registered: readonly string[]): void;
  /** `sessions.resend` (P4b-3): sends these sessions whole again; a no-op before `prepare`. */
  resend(sessionIds: readonly string[]): void;
  reconcile(
    trigger: "start" | "wake",
    budgetMs: number,
  ): Promise<{ poll: "ok" | "failed" | "skipped" }>;
  start(): void;
  stop(): Promise<void>;
  /** FB-95: the account check went from signed out to signed in; account alerts fall back. */
  accountSignedIn(): void;
  /** What the read ops answer from (FB-49 P5); null until `prepare` has built the parts. */
  readSide(): ReadSide | null;
  /** What the control ops run on (FB-49 P6); null until `prepare` has built the parts. */
  controlSide(): ControlSide | null;
  /** FB-49 P8: ids of the no-turn runs (commands listing, usage); shared with the usage source. */
  listing: ListingSessions;
  /** Op `attention.answer` (FB-49 P6b): the Claude checks and the delivery. */
  attentionAnswer(args: OpArgs<"attention.answer">): Promise<OpValue<"attention.answer">>;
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

/** What `welcome` said of the hub's computer (FB-94). */
export interface ClaudeHost {
  dataDir: string;
  uploadsDir: string;
  uploadsTtlHours?: number;
  dev: boolean;
}

/** What the hook path tells the plugin's event side (FB-49 P5): both go out as v2 events. */
export interface ClaudePluginEvents {
  /** The plugin's lines in the hub's log (`log` events). */
  log: Logger;
  /** From `welcome`; null when it gave no folder. */
  host(): ClaudeHost | null;
  /** `health.changed`. */
  health(data: EventData<"health.changed">): void;
  /** `turn.started` of an admitted prompt and `turn.ended` of a `Stop`. */
  turn<E extends "turn.started" | "turn.ended">(ev: E, data: EventData<E>): void;
  /** `session.upsert.applied`: what the session's host applies; null when it is gone. */
  applied(sessionId: string, applied: EventData<"session.upsert">["applied"]): void;
  /** `message.composed`: the hash of a hub message's text as the agent gets it. */
  composed(sessionId: string, hubMessageId: string, promptHash: string): void;
  /** `commands.changed`. */
  commandsChanged(sessionId: string, fetchedAt: number): void;
  /** `load.sample`: a poll's CPU, an admitted hook. */
  loadSample(data: EventData<"load.sample">): void;
  /** The roots of this computer's registered projects, in the core's order. */
  projectRoots(): readonly string[];
  /** The batch of one signal goes to the core as a `session.batch` event (P4b-2b). */
  sessionBatch(batch: EventData<"session.batch">): void;
  /** The plugin's own storage (`welcome.storage`, `storage.put`/`storage.delete`): hosts and the census. */
  storage: PluginStorage;
  /** The plugin's own stored sessions: every `sessions.seed` chunk received so far (P4b-2b). */
  seed(): readonly StoredOwnSession[];
  /** A hook or host activity of a session: nudges a watched conversation. */
  conversationNotify(sessionId: string, transcriptPath?: string | null): void;
  /** A `share_artifact` hook: becomes an `artifact.shared` event keyed by the tool-use id. */
  artifactShared(share: {
    sessionId: string;
    path: string;
    title: string;
    note: string | null;
    key: string;
  }): void;
  /** FB-49 P8: a hosted session's `rate_limit` frame (plan windows, percent and ISO times). */
  rateLimit(frame: RateLimitFrame): void;
  /** FB-49 P11: a hosted session's `context` frame (window fill; ids and numbers only). */
  contextReported(sessionId: string, frame: ContextFrame): void;
  /** FB-49 P11: the session's host is gone. */
  contextHostEnded(sessionId: string): void;
  /** FB-115: a hosted session's proposed next message; null: it holds no more. */
  suggestionReported(sessionId: string, frame: PromptSuggestionFrame | null): void;
  /** FB-49 P11: the transcript tail's reading (null: none usable); estimate for host-less sessions. */
  contextRead(sessionId: string, reading: ContextReading | null): void;
  /** The `no-hooks` rule's state (`hook-gap.ts`); absent in tests that need none. */
  hookGap?: HookGapWatch;
  /** FB-95: how turns end, for the account state (`account.ts`); absent in tests that need none. */
  account?: Pick<ClaudeAccount, "turnFailed" | "turnEndedWell">;
}

export function createClaudePhases(deps: ClaudeCoreDeps, events: ClaudePluginEvents): ClaudePhases {
  const { log } = events;
  const { config, db, bus, epoch, roster, roots, metrics, attentionRequests } = deps;

  // FB-24 / FB-49 P8: ids of the short no-turn runs; their hooks and poll rows are dropped.
  const listingSessions = new ListingSessions();
  // Built in `prepare`, in the order `main.ts` used to build them.
  let built: Built | null = null;
  // Set when the hook ingress is bound; `stop` and a failed `prepare` close it.
  let ingress: HookChannel | null = null;
  let held: HeldHooks | null = null;
  let sourcesStopped = false;

  interface Built {
    claude: ClaudeSessions;
    steps: ClaudeReconcileSteps;
    titles: TitleRefresher;
    sources: { start(): void; stop(): void };
    wiring: ClaudeWiring;
    census: () => Promise<AdminCensus>;
    readSide: ReadSide;
    controlSide: ControlSide;
    attention: AttentionDomain;
  }

  /**
   * What Swttch told, as JSON text, or null. The hub's `meta` first: both places are written, but
   * a release before FB-94 writes `meta` alone, so after a rollback the storage's copy is the older.
   */
  const swttchTold = (metaKey: string, key: string): string | null => {
    const inMeta = getMeta(db, metaKey);
    if (inMeta) return inMeta;
    const value = events.storage.get(key);
    return value === undefined ? null : JSON.stringify(value);
  };

  /** Stops the sources and gives every held hook 204, once (`core.stop` and the `stop` op both call). */
  const stopSources = (): void => {
    if (sourcesStopped) return;
    sourcesStopped = true;
    built?.sources.stop();
  };

  let channelOff = false;
  let scriptBroken: (() => boolean) | null = null;

  const closeIngress = async (): Promise<void> => {
    held?.releaseAll();
    const server = ingress;
    ingress = null;
    await server?.close();
  };

  /** `options`: the plugin's own settings; `config` holds the core's. */
  async function prepare(options: ClaudeOptions): Promise<{ hookPort: number }> {
    const host = events.host();
    if (host === null) {
      log.error("provider_prepare_failed", { code: "no_data_dir" });
      throw new ClaudePrepareError("prepare_failed");
    }
    const paths = dataPaths(host.dataDir);
    const { dev, uploadsDir } = host;
    const uploadsTtlHours = () => host.uploadsTtlHours ?? UPLOAD_TTL_HOURS;
    const claude = new ClaudeSessions({
      roots,
      membership: roster.membership,
      historyMs: config.historyDays * 24 * 3_600_000,
      emit: (batch) => {
        events.sessionBatch(batch);
        return undefined;
      },
      isAlive,
      hookGraceMs: options.hookGraceMs,
      endTombstoneMs: options.endTombstoneMs,
      log,
      // The attention domain is created below (AD-55 row P5′).
      hasOpenQuestion: (sessionId) => attentionRef?.hasOpenQuestion(sessionId) ?? false,
      ...(events.hookGap ? { hookGap: events.hookGap } : {}),
      modes: new PermissionModes(events.storage),
      ...(events.account ? { account: events.account } : {}),
    });
    // The plugin's own stored sessions arrive as `sessions.seed`; the open host records (plugin
    // storage) keep their sessions held by a (not yet linked) host (E02 story 3). The corrections
    // go out as `load` batches. A record whose session the core does not hold is dropped first
    // (the stand-in for the old foreign-key cascade), and so is a malformed one.
    const seed = events.seed();
    const hostStore = new HostStore(events.storage);
    // win32: a record whose host still runs stays, so the watcher can find that host again.
    const droppedHosts = hostStore.keepOnly(
      seed.map((row) => row.sessionId),
      ipc.pipes ? (_sessionId, record) => isAlive(record.hostPid) : undefined,
    );
    if (droppedHosts > 0) log.info("host_records_dropped", { count: droppedHosts });
    claude.load(seed, Date.now(), hostStore.open());

    let hookToken: string;
    try {
      if (retireExposedToken(paths)) log.info("hook_token_renewed", {});
      hookToken = ensureHookToken(paths.hookToken);
    } catch (error) {
      log.error("hook_token_failed", { code: errorCode(error) });
      throw new ClaudePrepareError("prepare_failed");
    }
    let recorder: HookRecorder | null = null;
    if (deps.hookRecordDir !== null) {
      recorder = createHookRecorder(deps.hookRecordDir, log);
      log.info("hook_record_mode", { on: true });
    }

    // The roster sink: hooks, polls and probes apply through it.
    let poller: AgentsPoller | null = null;
    let attentionRef: AttentionDomain | null = null;
    let titlesRef: TitleRefresher | undefined;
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
      // FB-49 P12: another plugin's subagents are served by the core's own watchdog; a session the
      // roster does not know stays this domain's.
      owns: (sessionId) => {
        const entry = roster.entry(sessionId);
        return entry === undefined || entry.record.provider === CLAUDE_PROVIDER;
      },
      // Late-bound: the sender needs the host links and the plugin registry, created below.
      // FB-49 P6b: the status ask goes through the core's gateway (`session.message`, origin
      // `watchdog`), late-bound in the core.
      send: (sessionId, text) => deps.watchdogAsk(sessionId, text),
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
    const hookCensus = new HookCensus(events.storage, log);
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
    const sink: RosterSink = {
      roster: claude,
      bus,
      log,
      census: hookCensus,
      report: (data) => events.health(data),
      turn: (ev, data) => events.turn(ev, data),
      onPollSoon: () => poller?.requestSoon(),
      metrics,
      watchdog,
      // Late-bound: the attention domain exists once the ingress is up (it needs `held`).
      afterApply: (signal, changes) => {
        attentionRef?.signal(signal);
        wantTitles(signal, changes);
      },
    };

    const heldHooks = new HeldHooks();
    held = heldHooks;
    /** Applies one admitted-or-not hook; true when admitted. */
    const applyHook = (signal: HookSignal): boolean => {
      const admitted = applyAndCommit(sink, signal).some((change) => change.kind === "hookSeen");
      if (admitted) {
        events.loadSample({ events: 1 });
        events.conversationNotify(signal.meta.session_id, signal.meta.transcript_path ?? null);
        if (signal.share && signal.event === "PostToolUse") {
          events.artifactShared({
            sessionId: signal.meta.session_id,
            path: signal.share.path,
            title: signal.share.title,
            note: signal.share.note,
            key: signal.share.toolUseId,
          });
        }
      }
      return admitted;
    };

    // Single instance, part 2: the exclusive hook port; the ingress applies hooks from here.
    try {
      ingress = await startHookChannel({
        port: options.hookPort,
        socketPath: ipc.pipes ? null : join(paths.home, HOOK_SOCKET_NAME),
        token: hookToken,
        onHook: applyHook,
        ignoreSession: (sessionId) => listingSessions.has(sessionId),
        // E03: a `PermissionRequest` is applied here, then held when the attention domain says so.
        onPermissionRequest: async (signal, content, hold) => {
          const admitted = applyHook(signal);
          if (!admitted || attentionRef === null) return { admitted, hold: false };
          // The core commits the hook's batch in its delivery microtask: the domain decides on
          // the committed state, after the observers that ran for this signal.
          await settled(sink);
          if (attentionRef === null) return { admitted, hold: false };
          const verdict = attentionRef.holdPermission(signal, content, hold.holdId);
          return { admitted, hold: verdict === "hold" };
        },
        held: heldHooks,
        maxHeld: options.attentionMaxHeld,
        onHeldClosed: (holdId) => attentionRef?.connectionClosed(holdId),
        log,
        dev,
        recorder,
      });
    } catch (error) {
      if (errorCode(error) === "EADDRINUSE") {
        log.warn("hook_port_in_use", { port: options.hookPort });
        throw new ClaudePrepareError("lock_held");
      }
      log.error("hook_bind_failed", { port: options.hookPort, code: errorCode(error) });
      throw new ClaudePrepareError("prepare_failed");
    }
    const hookPort = ingress.port;
    const hookAddress = ingress.address;
    channelOff = ingress.problem !== undefined;
    if (ingress.problem !== undefined) log.error("hook_channel_off", { code: ingress.problem });
    // Before any hook can arrive: an installed script of an older version cannot reach this core.
    try {
      const replaced = refreshInstalledShims(paths.home);
      if (replaced.length > 0) log.info("hook_shim_replaced", { files: replaced.join(",") });
    } catch (error) {
      log.error("hook_shim_replace_failed", { code: errorCode(error) });
    }
    scriptBroken = installedScriptCheck({
      stateDir: paths.home,
      sources: SHIM_SOURCES,
      windows: ipc.pipes,
    });
    // The boot-order pin (`packages/core/test/boot.test.ts`): hooks apply from this line on, so it
    // precedes `reconcile_started`.
    log.info("provider_prepared", { provider: "claude", hookPort });

    try {
      await buildRest();
      // Only once the port is bound and everything behind it stands.
      writeHookUrl(paths.hookUrl, hookAddress);
    } catch (error) {
      // The ingress is bound but the rest could not be built: release the port before failing.
      await closeIngress().catch(() => undefined);
      if (error instanceof ClaudePrepareError) throw error;
      log.error("provider_prepare_failed", { code: errorCode(error) });
      throw new ClaudePrepareError("prepare_failed");
    }
    // From here on this plugin's health is the hub's, also before the first signal.
    events.health({ health: claude.health, quiet: true });
    return { hookPort };

    async function buildRest(): Promise<void> {
      let pairedHostLinks: HostLinks | null = null;
      let attentionPlugin: SwttchRegistry | null = null;
      attentionRef = new AttentionDomain({
        requests: attentionRequests,
        db,
        bus,
        log,
        roster: {
          // FB-50: a session inside an ignored folder is not tracked (no requests, no push).
          entry: (sessionId) => {
            const found = claude.entry(sessionId);
            return found && claude.isIgnored(found.record) ? undefined : found;
          },
          wireIfInRoster: (sessionId, now) => roster.wireIfInRoster(sessionId, now),
        },
        responder: new ApprovalResponder({
          link: (sessionId) => pairedHostLinks?.get(sessionId),
          timeoutMs: options.hostCommandTimeoutMs,
          held: heldHooks,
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
        pluginAnswerFallback: options.pluginAnswerFallback,
        held: heldHooks,
        matchWaitMs: options.attentionMatchWaitMs,
        hookGraceMs: options.hookGraceMs,
        pollSoon: () => poller?.requestSoon(),
        mono: () => performance.now(),
      });
      const attention = attentionRef;
      try {
        attention.boot();
      } catch (error) {
        log.error("attention_boot_failed", { code: errorCode(error) });
      }

      // Host frames reach the attention domain through the sink's `afterApply`.
      const hostSignal = (signal: HostSignal) => {
        applyAndCommit(sink, signal);
      };
      // FB-110: a mode a host told, or one a switch of the hub applied.
      const modeApplied = (sessionId: string, mode: string | null, switched = false): void => {
        const at = stampOf(systemClock);
        applyAndCommit(sink, { kind: "mode", sessionId, mode, switched, at });
      };

      // Session hosts (E02 AD-39, AD-44): the host token, the links and the watcher exist
      // before `reconcile(start)`, whose `hosts` step links every running host. Hosts never
      // depend on the core: shutdown closes the links and leaves every host running.
      let hostToken: string;
      try {
        hostToken = ensureHostToken(paths.hostToken);
      } catch (error) {
        log.error("host_token_failed", { code: errorCode(error) });
        throw new ClaudePrepareError("prepare_failed");
      }
      // Deletes the host's record; the reason (`vanished`, `link_lost`, the host's exit reason,
      // ...) used to be a column and is now only logged.
      const endHostRecord = (sessionId: string, reason: string) => {
        try {
          if (hostStore.end(sessionId)) log.info("host_record_ended", { sessionId, reason });
        } catch (error) {
          log.error("host_record_failed", { sessionId, code: errorCode(error) });
        }
      };
      let commandsRef: SessionCommandsService | null = null;
      // FB-72: the model and effort each session runs with (host reports, stored effort, switch
      // records). A change re-sends the session; a new record makes open conversations reload.
      let projectModelsRef: ProjectModelsService | null = null;
      const links = new HostLinks({
        token: hostToken,
        coreEpoch: epoch,
        commandTimeoutMs: options.hostCommandTimeoutMs,
        log,
        onSignal: hostSignal,
        // After the observers of a `ready` read from the socket in the same chunk.
        onPermission: (sessionId, frame) =>
          afterObservers(sink, () => attention.hostPermission(sessionId, frame)),
        onActivity: (sessionId) => events.conversationNotify(sessionId),
        onCommands: (sessionId, frame) => commandsRef?.hostReported(sessionId, frame),
        onRateLimit: (_sessionId, frame) => events.rateLimit(frame),
        onContext: (sessionId, frame) => events.contextReported(sessionId, frame),
        onSuggestion: (sessionId, frame) => events.suggestionReported(sessionId, frame),
        onSettings: (sessionId, applied) =>
          events.applied(sessionId, {
            model:
              applied.model === null ? null : { value: applied.model, displayName: applied.model },
            effort: applied.effort ?? null,
          }),
        onPermissionMode: (sessionId, mode, switched) => modeApplied(sessionId, mode, switched),
        onEnded: (sessionId, reason) => {
          commandsRef?.forget(sessionId);
          events.contextHostEnded(sessionId);
          events.suggestionReported(sessionId, null);
          events.applied(sessionId, null);
          endHostRecord(sessionId, reason);
        },
      });
      pairedHostLinks = links;
      // FB-68: models and effort per project root; filled by the same listing run as the commands.
      const sessionCommands = new SessionCommandsService({
        cwdOf: (sessionId) => claude.entry(sessionId)?.record.cwd ?? null,
        hostAlive: (sessionId) => links.get(sessionId) !== undefined,
        list: createSdkListing({
          claudeBin: claudeExe(options.claudeBin),
          onProject: (cwd, raw) => projectModelsRef?.record(cwd, raw),
        }),
        listing: listingSessions,
        log,
        projectIdOf: (cwd) => listProjects(db).find((row) => localRoot(row) === cwd)?.id ?? null,
        onChanged: (sessionId, fetchedAt) => events.commandsChanged(sessionId, fetchedAt),
      });
      commandsRef = sessionCommands;
      const projectModels = new ProjectModelsService({
        warm: (cwd, refresh, full) =>
          sessionCommands.getByCwd(cwd, { refresh: refresh === true, full: full === true }),
      });
      projectModelsRef = projectModels;

      // The Swttch registry (created before the launcher, which reads its pin).
      const swttch = swttchConfigFor(options.swttch);
      const registry = new SwttchRegistry({
        enabled: swttch.enabled,
        dir: swttch.registryDir,
        roots,
        onSignal: (signal) => applyAndCommit(sink, signal),
        // FB-94: the plugin's storage, and the hub's `meta`, where a release before this one
        // reads them; both are written while a rollback may need that.
        onCapabilities: (backends) => {
          events.storage.put(SWTTCH_CAPABILITIES_KEY, { backends });
          try {
            setMeta(db, "swttch_capabilities", JSON.stringify({ backends }));
          } catch (error) {
            log.error("swttch_capabilities_store_failed", { code: errorCode(error) });
          }
        },
        onPin: (pin) => {
          events.storage.put(SWTTCH_PIN_KEY, pin);
          try {
            setMeta(db, "swttch_holder_pin", JSON.stringify(pin));
          } catch (error) {
            log.error("swttch_pin_store_failed", { code: errorCode(error) });
          }
        },
        initialPin: readHolderPin(swttchTold("swttch_holder_pin", SWTTCH_PIN_KEY)),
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
      const launcher = new Launcher({
        db,
        hosts: hostStore,
        roster: claude,
        links,
        log,
        config: options,
        paths: { hosts: paths.hosts, hostToken: paths.hostToken, logs: paths.logs },
        coreDev: dev,
        uploadsTtlHours,
        composed: events.composed,
        onSignal: hostSignal,
        // FB-7: hosts announce themselves to Swttch only with the switch on, the registry dir
        // present and a Swttch of the pinned series seen (now or last time).
        swttchHolder: () =>
          swttch.enabled &&
          swttch.holder &&
          existsSync(swttch.registryDir) &&
          registry.holderPinned()
            ? { registryDir: swttch.registryDir }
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
        endHost: (sessionId, reason) => endHostRecord(sessionId, reason),
        openHosts: () => hostStore.open(),
        backfillStartTime: (sessionId, hostPid, startTime) =>
          hostStore.backfillStartTime(sessionId, hostPid, startTime),
        isLaunching: (sessionId) => launcher.isLaunching(sessionId),
        known: (sessionId) => claude.entry(sessionId) !== undefined,
        log,
      });
      const agentsPoller = new AgentsPoller({
        run: (timeoutMs) => runAgentsJson(claudeExe(options.claudeBin), timeoutMs),
        timeoutMs: options.pollTimeoutMs,
        hasProjects: () => roots().length > 0,
        anyBusy: () => claude.anyBusy(),
        busyMs: options.pollBusyMs,
        idleMs: options.pollIdleMs,
        debounceMs: options.pollDebounceMs,
        minGapMs: options.pollMinGapMs,
        // FB-24: a listing run's own session never becomes a roster row.
        onSignal: (signal) => applyAndCommit(sink, withoutListingRows(signal, listingSessions)),
        onRun: (cpuMs) => events.loadSample({ cpuMs }),
        log,
      });
      poller = agentsPoller;
      const probe = new ProcessProbe({
        livePids: () => claude.livePids(),
        onSignal: (signal) => applyAndCommit(sink, signal),
        onError: (error) =>
          log.error("probe_apply_failed", {
            name: error instanceof Error ? error.name : "unknown",
          }),
        onSample: (rows, at) => watchdog.cpuSample(rows, at),
        log,
      });
      const titles = new TitleRefresher({
        cwdOf: (sessionId) => claude.entry(sessionId)?.record.cwd ?? null,
        liveIds: () => claude.sessionIds(true),
        // FB-72: the model of the transcript's latest assistant message (tail read, id only).
        readModel: async (sessionId, dir) => {
          const file = locateTranscript(defaultTranscriptRoot(), sessionId, dir);
          if (file === null) return null;
          // FB-49 P11: the same tail also gives the context estimate of a host-less session.
          const tail = await readTail(file);
          if (tail === null) return null;
          const reading = contextReadingOf(tail);
          if (reading !== undefined) events.contextRead(sessionId, reading);
          return latestModelOf(tail);
        },
        readEffort: async (sessionId, dir) => {
          const file = locateTranscript(defaultTranscriptRoot(), sessionId, dir);
          return file === null ? null : readLatestEffort(file);
        },
        onSignal: (signal) => applyAndCommit(sink, signal),
        log,
      });
      titlesRef = titles;
      const sources = claudeProvider({
        titles,
        registry,
        poller: agentsPoller,
        probe,
        watchdog,
        hostWatcher,
        links,
        attention,
        held: heldHooks,
      });

      const sender = new MessageSender({
        roster: claude,
        store: roster,
        links,
        plugin: registry,
        composed: events.composed,
        uploadsTtlHours,
      });

      // Conversations and history read through the SDK (AD-7: the only SDK callers); the core
      // builds its services around these readers.
      const unrecognizedCensus = new UnrecognizedCensus();
      const transcriptReader = createSdkTranscriptReader();
      const conversationReader = createSdkConversationReader(undefined, {
        uploadsRoot: uploadsDir,
        onUnrecognized: (type, subtype) => unrecognizedCensus.add(type, subtype),
      });

      // FB-49 P5: the conversation reads the plugin serves as `conversation.page` and `.outline`.
      const conversation = new ClaudeConversation({
        reader: conversationReader,
        session: (sessionId) => roster.entry(sessionId)?.record,
        project: (projectId) => {
          const row = getProject(db, projectId);
          const rootPath = row ? localRoot(row) : null;
          // FB-83: a machine's project is nothing Claude on this computer may read or launch in.
          return row && rootPath !== null ? { projectId: row.id, rootPath } : null;
        },
        projects: () => [...roots()],
        list: (dirs) => listSessionsIn(transcriptReader, dirs),
        folders: (projectId) => claude.foldersOf(projectId),
        log,
      });
      // The continue guard (E02 story 4, AD-42): where a session lives, its uncached transcript
      // list and a best-effort registry rescan.
      launcher.setContinueSources({
        locate: (sessionId, at) => conversation.locate(sessionId, at),
        listSessions: (dir) => transcriptReader.listSessions(dir),
        rescanRegistry: () => registry.rescan(),
      });

      const steps = new ClaudeReconcileSteps({
        pollNow: (timeoutMs) => agentsPoller.pollNow(timeoutMs),
        rescanRegistry: () => registry.rescan(),
        probeTick: () => probe.tick(),
        reconcileHosts: (trigger, remainingMs) => hostWatcher.reconcileHosts(trigger, remainingMs),
        hasProjects: () => roots().length > 0,
        clock: systemClock,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log,
        pollTimeoutMs: options.reconcilePollTimeoutMs,
      });

      const census = () =>
        buildCensus({
          hookFields: () => hookCensus.toJSON(),
          hookFieldSeen: () => hookCensus.seenJSON(),
          unrecognized: () => unrecognizedCensus.toJSON(),
          hostProtocol: HOST_PROTOCOL_VERSION,
          lastRowKeys: () => agentsPoller.lastRowKeys,
          unknownStatuses: () => claude.unknownStatusCensus,
          swttchHealth: () => claude.health.swttch,
          subagentMetaKeys: () => watchdog.metaKeys(),
          swttchCapabilities: () => swttchTold("swttch_capabilities", SWTTCH_CAPABILITIES_KEY),
          firstRoot: () => events.projectRoots()[0] ?? null,
          // The core puts the registered projects' names here: a plugin does not know them.
          projectNames: () => [],
          sessionKeys: (dir) => sessionKeys(dir),
          log,
        });

      const wiring: ClaudeWiring = {
        watchdog,
        sessionsCommitted: (changes) => sessionsCommitted(sink, changes),
        modelName: (sessionId, modelId) => {
          const record = claude.entry(sessionId)?.record;
          if (!record?.cwd) return modelId;
          const root = roots().find((r) => r.projectId === record.projectId)?.rootPath;
          return projectModelsRef?.displayName(record.cwd, modelId, root) ?? modelId;
        },
        start: () => start(),
        stop: () => stopSources(),
        closeIngress,
      };
      built = {
        claude,
        steps,
        titles,
        // Core shutdown: a hung listing is aborted first (FB-84), it must not delay the API close.
        sources: {
          start: () => sources.start(),
          stop: () => {
            sessionCommands.stop();
            sources.stop();
          },
        },
        wiring,
        census,
        attention,
        controlSide: {
          sender,
          expectInterrupt: (sessionId) => claude.expectInterrupt(sessionId),
          models: projectModels,
          cwdOf: (sessionId) => roster.entry(sessionId)?.record.cwd ?? null,
          launcher,
          modeApplied: (sessionId, mode) => modeApplied(sessionId, mode, true),
          projectIdOf: (root) =>
            listProjects(db).find((row) => localRoot(row) === root)?.id ?? null,
          rosterHas: (sessionId) => roster.entry(sessionId) !== undefined,
          claudeUsable: () => resolveClaudeExe(options.claudeBin) !== null,
        },
        readSide: {
          conversation,
          transcriptReader,
          heldTitle: (sessionId) => claude.heldTitle(sessionId),
          onHistory: (ok) =>
            void applyAndCommit(sink, { kind: "historyHealth", ok, at: stampOf(systemClock) }),
          commands: sessionCommands,
          models: projectModels,
        },
      };
      deps.expose(wiring);
    }
  }

  async function reconcile(
    trigger: "start" | "wake",
    budgetMs: number,
  ): Promise<{ poll: "ok" | "failed" | "skipped" }> {
    if (built === null) return { poll: "skipped" };
    const { steps, titles, claude } = built;
    const poll = await steps.run(trigger, budgetMs > 0 ? budgetMs : DEFAULT_RECONCILE_BUDGET_MS);
    if (trigger === "start") {
      // FB-5: refill the titles dropped from the store (SDK reads, memory only), after the
      // reconcile.
      titles.boot(
        roster
          .rosterSessions(Date.now())
          .map((session) => session.sessionId)
          .filter((sessionId) => claude.entry(sessionId) !== undefined),
      );
    }
    return { poll };
  }

  let sourcesStarted = false;
  function start(): void {
    // One start only: the host watcher is not idempotent.
    if (sourcesStarted) return;
    sourcesStarted = true;
    built?.sources.start();
    log.info("provider_started", { provider: "claude" });
  }

  async function stop(): Promise<void> {
    stopSources();
    await closeIngress();
  }

  return {
    listing: listingSessions,
    prepare,
    census: () => built?.census() ?? null,
    hooksOff: () => channelOff || (scriptBroken?.() ?? false),
    projectsSet: (registered) => built?.claude.forgetProject(registered),
    resend: (sessionIds) => built?.claude.resend(sessionIds, Date.now()),
    accountSignedIn: () => built?.claude.accountSignedIn(Date.now()),
    reconcile,
    start,
    stop,
    readSide: () => built?.readSide ?? null,
    controlSide: () => built?.controlSide ?? null,
    attentionAnswer: async (args) => {
      if (built === null) throw new ProviderError("not_live", "The Claude provider is not ready.");
      return built.attention.answerOp(args);
    },
  };
}
