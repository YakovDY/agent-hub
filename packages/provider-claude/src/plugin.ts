/**
 * The Claude Code provider as a first-party inline plugin (FB-49 P4, AD-99…AD-102): the module
 * the core loads for the `@agent-hub/provider-claude` specifier. `connect(channel, services)`
 * receives the core's in-process services (`ClaudeCoreDeps`, only ever handed to a first-party
 * inline module), builds the Claude phases and answers the lifecycle ops:
 *
 * - `prepare` takes the hook port (the second single-instance lock; `lock_held` when another
 *   core has it) and builds every part, so hooks apply from here on;
 * - `reconcile` runs the registry, poll, probe and host steps inside the core's reconcile;
 * - `start` starts the schedulers after the API bound; `stop` releases held hooks, stops the
 *   sources and closes the ingress.
 *
 * P5 read side: `conversation.page`, `conversation.outline`, `history.list`, `commands.list` and
 * `models.list` (see `read-ops.ts`).
 *
 * Sessions reach the core only as `session.batch` events (P4b-2b): `ClaudeSessions` keeps them in a
 * private store, boots from the core's `sessions.seed` notes and follows `projects.set`.
 */

import { toTime, type UsageSnapshot } from "@agent-hub/contract";
import {
  defineProvider,
  type EventData,
  type Manifest,
  type ProviderChannel,
  type ProviderContext,
  ProviderError,
  type ProviderModule,
  type StoredOwnSession,
} from "@agent-hub/contract/provider/v2";
import type { ClaudeCoreDeps } from "@agent-hub/core/internal/providers/first-party";
import { ClaudeAccount } from "./account.ts";
import { ClaudeContexts } from "./context/service.ts";
import { claudeExe } from "./control/launcher.ts";
import { createControlOps } from "./control-ops.ts";
import { ConversationWatcher } from "./conversation-watch.ts";
import { folderTrustOf } from "./folder-trust.ts";
import { createHookGapNotice } from "./hook-gap.ts";
import { createHooksOffNotice } from "./hooks-off.ts";
import { eventLogger } from "./log.ts";
import {
  type ClaudeOptions,
  ClaudeOptionsError,
  defaultClaudeBin,
  parseClaudeOptions,
} from "./options.ts";
import { createReadOps } from "./read-ops.ts";
import { MapStorage } from "./storage.ts";
import { ClaudeSuggestions } from "./suggestions.ts";
import { CLAUDE_TEXTS } from "./texts.ts";
import { ClaudeUsage } from "./usage/service.ts";
import { createSdkSignedOutCheck, createSdkUsage } from "./usage/source.ts";
import { type ClaudeHost, ClaudePrepareError, createClaudePhases } from "./wiring.ts";

export const PACKAGE_VERSION = "0.1.0";

/** What the Claude plugin declares (`Snapshot.providers`, `GET /admin/v1/providers`). */
export const manifest: Manifest = {
  id: "claude",
  name: "Claude Code",
  version: PACKAGE_VERSION,
  api: 2,
  agent: { name: "claude" },
  // FB-94: the hub names a launched session first and keeps the effort over a continue.
  hub: { proposedIds: true, reapplyEffort: true },
  capabilities: {
    sessions: true,
    subagents: { watchdog: { signs: ["event", "output", "cpu"] } },
    conversation: { outline: true, subagentTraces: true, live: true },
    history: true,
    launch: true,
    continue: true,
    message: true,
    interrupt: true,
    stop: true,
    takeOver: true,
    attention: { permission: true, question: true },
    commands: true,
    models: { effort: true, switchRunning: true },
    permissionMode: { switchRunning: true },
    uploads: { images: true, files: true },
    artifacts: true,
    activity: { toolErrors: true, background: true },
    usage: true,
    context: { categories: true },
    suggestions: true,
  },
  texts: CLAUDE_TEXTS,
  // What Claude Code loads from a project root; matched by existence only (AD-111).
  projectMarkers: [".claude", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json"],
};

function isDeps(value: unknown): value is ClaudeCoreDeps {
  return (
    typeof value === "object" &&
    value !== null &&
    "config" in value &&
    "db" in value &&
    "expose" in value
  );
}

/** The plugin for one set of core services; `connect` of the default export calls it. */
export function createClaudeModule(deps: ClaudeCoreDeps): ProviderModule {
  // Events leave through the channel's `ctx.emit`, known once the first op or note arrives.
  let context: ProviderContext | null = null;
  const log = eventLogger((data) => context?.emit("log", data));
  // From `welcome` and `projects.set`.
  let host: ClaudeHost | null = null;
  let projectRoots: string[] = [];
  const watcher = new ConversationWatcher({
    emit: (sessionId) => context?.emit("conversation.changed", { sessionId }),
    log,
  });
  // `sessions.seed` chunks arrive before `prepare` (the runtime sends them right after `welcome`).
  const seed: StoredOwnSession[] = [];
  // The plugin's own storage (AD-105): `welcome` fills it (before the seed and `prepare`); hosts
  // and the hook census read and write it, every write also goes out as a storage event.
  const storage = new MapStorage((ev, data) => {
    if (ev === "storage.put") context?.emit("storage.put", { key: data.key, value: data.value });
    else context?.emit("storage.delete", { key: data.key });
  });
  // Late-bound: the usage state needs the phases' listing registry, the phases need `rateLimit`.
  let usage: ClaudeUsage | null = null;
  const contexts: ClaudeContexts = new ClaudeContexts({
    // Its own upsert, not a batch field: `ClaudeContexts` spaces the values the way the core
    // accepts them, and a context change is no fact of the session's state.
    onChange: (sessionId, value) => context?.emit("session.upsert", { sessionId, context: value }),
    persistWindows: (value) => context?.emit("storage.put", { key: "contextWindows", value }),
    log,
  });
  // FB-115: proposals of the hosts; on by default, `welcome.options` may turn them off.
  const suggestions = new ClaudeSuggestions({
    onChange: (sessionId, suggestion) => context?.emit("session.upsert", { sessionId, suggestion }),
    enabled: () => options?.promptSuggestions !== false,
  });
  let emitNotice: ((data: EventData<"notice">) => void) | null = null;
  // `no-hooks`: set while a session has turned busy with no hook (hook-gap.ts). A change before
  // `start` is emitted again there, as `poll_failing` is.
  const hookNotice = createHookGapNotice();
  const hookGap = hookNotice.watch;
  // FB-107: the hub knows it gets no hooks (no channel, or no usable installed script).
  const hooksOff = createHooksOffNotice(() => phases.hooksOff());
  // FB-95: the sign-in state (memory only); a no-turn run reads it, sessions tell how turns end.
  let account: ClaudeAccount | null = null;
  // `poll_failing` mirrors `health.agentsPoll`; the v1 banner keeps reading the health field.
  let pollFailing = false;
  const phases = createClaudePhases(deps, {
    log,
    host: () => host,
    turn: (ev, data) => context?.emit(ev, data),
    applied: (sessionId, applied) => context?.emit("session.upsert", { sessionId, applied }),
    composed: (sessionId, hubMessageId, promptHash) =>
      context?.emit("message.composed", { sessionId, hubMessageId, promptHash }),
    health: (data) => {
      context?.emit("health.changed", data);
      const failing = data.health.agentsPoll === "failing";
      if (failing === pollFailing) return;
      pollFailing = failing;
      emitNotice?.({ code: "poll_failing", tone: "error", active: failing });
    },
    commandsChanged: (sessionId, fetchedAt) =>
      context?.emit("commands.changed", { sessionId, fetchedAt: toTime(fetchedAt) }),
    loadSample: (data) => context?.emit("load.sample", data),
    projectRoots: () => projectRoots,
    hookGap,
    account: {
      turnFailed: (alert) => account?.turnFailed(alert),
      turnEndedWell: () => account?.turnEndedWell(),
    },
    rateLimit: (frame) => usage?.hostReported(frame.windows, frame.at),
    contextReported: (sessionId, frame) => contexts.hostReported(sessionId, frame),
    contextHostEnded: (sessionId) => contexts.hostEnded(sessionId),
    contextRead: (sessionId, reading) => contexts.transcriptRead(sessionId, reading),
    suggestionReported: (sessionId, frame) => suggestions.report(sessionId, frame),
    sessionBatch: (batch) => context?.emit("session.batch", batch),
    storage,
    seed: () => {
      // Handed over once: the store owns the rows from here.
      const rows = [...seed];
      seed.length = 0;
      return rows;
    },
    conversationNotify: (sessionId, path) => watcher.notify(sessionId, path),
    artifactShared: ({ note, ...share }) =>
      context?.emit("artifact.shared", note === null ? share : { ...share, note }),
  });
  // `welcome.options`, parsed by `prepare`.
  let given: Record<string, unknown> = {};
  let options: ClaudeOptions | null = null;
  // The folder of the no-turn runs is known from `welcome`, so it is read per run.
  const noTurn = () => ({
    claudeBin: () => claudeExe(options?.claudeBin ?? defaultClaudeBin()),
    get cwd() {
      return host?.dataDir ?? "";
    },
    listing: phases.listing,
  });
  account = new ClaudeAccount({
    check: createSdkSignedOutCheck(noTurn()),
    onSignedIn: () => phases.accountSignedIn(),
  });
  usage = new ClaudeUsage({
    read: createSdkUsage(
      Object.assign(noTurn(), {
        onAccount: (signedOut: boolean | null) => account?.report(signedOut),
      }),
    ),
    emit: (snapshot) => context?.emit("usage.updated", snapshot),
    persist: (raw) =>
      raw === null
        ? context?.emit("storage.delete", { key: "usage" })
        : context?.emit("storage.put", { key: "usage", value: raw }),
    log,
  });
  let restored: UsageSnapshot | null = null;
  const read = createReadOps(() => phases.readSide());
  const control = createControlOps(() => phases.controlSide(), {
    account,
    folderTrust: (root) => folderTrustOf(root),
  });
  return defineProvider({
    manifest,
    ops: {
      prepare: async (_args, ctx) => {
        context = ctx;
        try {
          const parsed = parseClaudeOptions(given, deps.portOffset);
          // The user's own word: what a log code may not hold is masked, so the hint still names it.
          for (const key of parsed.unknownKeys) {
            log.warn("config_unknown_key", {
              key: key.replace(/[^A-Za-z0-9_.:,+-]/g, "_").slice(0, 128),
            });
          }
          options = parsed.options;
          return await phases.prepare(options);
        } catch (error) {
          if (error instanceof ClaudeOptionsError) {
            throw new ProviderError("bad_options", error.message, { details: { key: error.key } });
          }
          if (error instanceof ClaudePrepareError) throw new ProviderError(error.code);
          throw error;
        }
      },
      census: async () => {
        const census = phases.census();
        if (census === null) {
          throw new ProviderError("not_live", "The Claude provider is not ready.");
        }
        return { ...(await census) };
      },
      reconcile: (args) => {
        // The Mac slept: the time asleep is no silence of the hooks.
        if (args.trigger === "wake") hookGap.reset();
        return phases.reconcile(args.trigger, args.budgetMs);
      },
      start: (_args, ctx) => {
        context = ctx;
        emitNotice = (data) => ctx.emit("notice", data);
        // FB-115: switched off in the options: the hub offers nothing.
        if (options?.promptSuggestions === false) {
          const { suggestions: _off, ...capabilities } = manifest.capabilities;
          ctx.emit("capabilities.changed", { capabilities });
        }
        // A poll that began failing during the start reconcile was seen before this op.
        if (pollFailing) emitNotice({ code: "poll_failing", tone: "error", active: true });
        hooksOff.start(emitNotice);
        hookNotice.start((notice) => hooksOff.gap(notice));
        phases.start();
        if (restored !== null) ctx.emit("usage.updated", restored);
        return {};
      },
      stop: async () => {
        hooksOff.stop();
        watcher.stop();
        contexts.stop();
        await phases.stop();
        return {};
      },
      "session.message": (args) => control["session.message"](args),
      "session.interrupt": (args) => control["session.interrupt"](args),
      "session.stop": (args) => control["session.stop"](args),
      "session.setModel": (args) => control["session.setModel"](args),
      "session.setPermissionMode": (args) => control["session.setPermissionMode"](args),
      "session.launch": (args) => control["session.launch"](args),
      "session.continue": (args) => control["session.continue"](args),
      "launch.describe": (args) => control["launch.describe"](args),
      "attention.answer": (args) => phases.attentionAnswer(args),
      "conversation.page": (args) => read["conversation.page"](args),
      "conversation.outline": (args) => read["conversation.outline"](args),
      "history.list": (args) => read["history.list"](args),
      "commands.list": (args) => read["commands.list"](args),
      "models.list": (args) => read["models.list"](args),
      "session.contextDetail": (args) => contexts.detail(args.sessionId),
      "usage.refresh": async (_args, ctx) => {
        context = ctx;
        return usage?.refresh() ?? null;
      },
    },
    notes: {
      "sessions.seed": (args, ctx) => {
        context = ctx;
        seed.push(...args.sessions);
      },
      "sessions.resend": (args, ctx) => {
        context = ctx;
        phases.resend(args.sessionIds);
      },
      "projects.set": (args) => {
        projectRoots = args.projects.map((project) => project.root);
        phases.projectsSet(args.projects.map((project) => project.projectId));
      },
      welcome: (args, ctx) => {
        context = ctx;
        given = args.options;
        projectRoots = args.projects.map((project) => project.root);
        host =
          args.dataDir === undefined || args.uploadsDir === undefined
            ? null
            : {
                dataDir: args.dataDir,
                uploadsDir: args.uploadsDir,
                ...(args.uploadsTtlHours === undefined
                  ? {}
                  : { uploadsTtlHours: args.uploadsTtlHours }),
                dev: args.dev === true,
              };
        storage.load(args.storage);
        usage?.setLocale(args.locale);
        restored = usage?.restore(args.storage.usage) ?? null;
        contexts.setLocale(args.locale);
        contexts.restore(args.storage.contextWindows);
      },
      "session.forget": (args) => {
        contexts.forget(args.sessionId);
        suggestions.forget(args.sessionId);
      },
      "conversation.watch": (args, ctx) => {
        context = ctx;
        watcher.watch(args.sessionId, args.on);
      },
    },
  });
}

const plugin: { api: 2; connect(channel: ProviderChannel, services?: unknown): void } = {
  api: 2,
  connect(channel: ProviderChannel, services?: unknown) {
    if (!isDeps(services)) throw new Error("the Claude plugin is first-party: no core services");
    createClaudeModule(services).connect(channel);
  },
};

export default plugin;
